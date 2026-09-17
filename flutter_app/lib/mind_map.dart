import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';

import 'appearance.dart';

class MindMap extends StatefulWidget {
  const MindMap({
    super.key,
    required this.snapshot,
    required this.layout,
    required this.appearance,
    this.selectedId,
    required this.onSelect,
    required this.onLayoutChanged,
    required this.onAction,
    this.captureKey,
  });

  final Map<String, dynamic> snapshot;
  final Map<String, dynamic> layout;
  final Map<String, dynamic> appearance;
  final String? selectedId;
  final ValueChanged<String> onSelect;
  final ValueChanged<Map<String, dynamic>> onLayoutChanged;
  final void Function(String action, String? worktreeId) onAction;
  final GlobalKey? captureKey;

  @override
  MindMapState createState() => MindMapState();
}

class MindMapState extends State<MindMap> {
  static const _treeSize = Size(310, 236);
  static const _repositorySize = Size(208, 218);
  static const _scenePadding = 320.0;
  static const _minZoom = .12;
  static const _maxZoom = 2.5;

  final TransformationController _transform = TransformationController();
  final GlobalKey _ownCaptureKey = GlobalKey();
  Map<String, Offset> _positions = {};
  Rect _scene = Rect.zero;
  Size _viewport = Size.zero;
  bool _initialized = false;
  bool _dragging = false;
  bool _exporting = false;
  String? _dragId;
  Offset? _dragStartGlobal;
  Offset? _dragStartPosition;
  double? _verticalGuide;
  double? _horizontalGuide;

  Map<String, dynamic> get _repo => _map(widget.snapshot['repo']);
  List<Map<String, dynamic>> get _worktrees =>
      (widget.snapshot['worktrees'] as List? ?? []).map(_map).toList();
  Map<String, dynamic> get _appearance => {
        ...defaultAppearance,
        ...widget.appearance,
      };
  GlobalKey get _captureKey => widget.captureKey ?? _ownCaptureKey;
  double get _scale => _transform.value.getMaxScaleOnAxis();
  Color _color(String key) => deskColor(_appearance[key]);

  static Map<String, dynamic> _map(dynamic value) =>
      value is Map ? Map<String, dynamic>.from(value) : {};
  static double _number(dynamic value, [double fallback = 0]) =>
      value is num && value.isFinite ? value.toDouble() : fallback;
  static int _count(dynamic value) => value is num ? value.toInt() : 0;
  static String _baseName(dynamic path) {
    final pieces = path.toString().split('/').where((part) => part.isNotEmpty);
    return pieces.isEmpty ? path.toString() : pieces.last;
  }

  @override
  void initState() {
    super.initState();
    _readPositions();
  }

  @override
  void didUpdateWidget(covariant MindMap oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (_map(oldWidget.snapshot['repo'])['id'] != _repo['id']) {
      _initialized = false;
      _readPositions();
    } else if (!_dragging) {
      final previousScene = _scene;
      _readPositions();
      _compensateOrigin(previousScene);
    }
  }

  @override
  void dispose() {
    _transform.dispose();
    super.dispose();
  }

  Map<String, Offset> _arrangedPositions() {
    final trees = _worktrees;
    final result = <String, Offset>{'repository': const Offset(20, 30)};
    final half = (trees.length / 2).ceil();
    for (var i = 0; i < trees.length; i++) {
      final left = i < half;
      final row = left ? i : i - half;
      final rows = left ? half : trees.length - half;
      result[trees[i]['id'].toString()] = Offset(
        left ? -405 : 405,
        (row - (rows - 1) / 2) * 290 - 5,
      );
    }
    return result;
  }

  void _readPositions() {
    _positions = _arrangedPositions();
    final stored = _map(widget.layout['positions']);
    for (final id in _positions.keys.toList()) {
      final point = _map(stored[id]);
      if (point['x'] is num && point['y'] is num) {
        _positions[id] = Offset(_number(point['x']), _number(point['y']));
      }
    }
    _updateScene();
  }

  Size _nodeSize(String id) => id == 'repository' ? _repositorySize : _treeSize;

  Rect get _nodeBounds {
    Rect? bounds;
    for (final item in _positions.entries) {
      final rect = item.value & _nodeSize(item.key);
      bounds = bounds == null ? rect : bounds.expandToInclude(rect);
    }
    return bounds ?? (Offset.zero & _repositorySize);
  }

  void _updateScene() {
    _scene = _nodeBounds.inflate(_scenePadding);
  }

  void _compensateOrigin(Rect oldScene) {
    if (!_initialized || oldScene == _scene) return;
    final delta = (_scene.topLeft - oldScene.topLeft) * _scale;
    final translation = _transform.value.getTranslation();
    _setTransform(_scale, Offset(translation.x, translation.y) + delta);
  }

  void _setTransform(double scale, Offset translation) {
    final matrix = Matrix4.identity();
    matrix.setEntry(0, 0, scale);
    matrix.setEntry(1, 1, scale);
    matrix.setEntry(0, 3, translation.dx);
    matrix.setEntry(1, 3, translation.dy);
    _transform.value = matrix;
  }

  Map<String, dynamic> _layoutValue() {
    final translation = _transform.value.getTranslation();
    return {
      ...widget.layout,
      'positions': {
        ..._map(widget.layout['positions']),
        for (final point in _positions.entries)
          point.key: {'x': point.value.dx, 'y': point.value.dy},
      },
      'names': _map(widget.layout['names']),
      // Persist world coordinates, so the web and native clients share layouts.
      'viewport': {
        'x': translation.x - _scene.left * _scale,
        'y': translation.y - _scene.top * _scale,
        'zoom': _scale,
      },
    };
  }

  void _persist() {
    if (mounted && !_exporting) widget.onLayoutChanged(_layoutValue());
  }

  /// Show every worktree, regardless of the current pan or zoom.
  void fit() {
    if (_viewport.isEmpty) return;
    final bounds = _nodeBounds.inflate(60);
    final zoom = math
        .min(
          (_viewport.width - 40) / bounds.width,
          (_viewport.height - 100) / bounds.height,
        )
        .clamp(_minZoom, 1.0)
        .toDouble();
    final center = bounds.center - _scene.topLeft;
    _setTransform(
      zoom,
      Offset(_viewport.width / 2, (_viewport.height - 30) / 2) - center * zoom,
    );
    _persist();
  }

  void zoom(double factor) {
    if (_viewport.isEmpty || !factor.isFinite || factor <= 0) return;
    final oldScale = _scale;
    final nextScale = (oldScale * factor).clamp(_minZoom, _maxZoom).toDouble();
    final center = _viewport.center(Offset.zero);
    final translation = _transform.value.getTranslation();
    final oldOffset = Offset(translation.x, translation.y);
    _setTransform(
      nextScale,
      center - (center - oldOffset) * (nextScale / oldScale),
    );
    _persist();
  }

  void arrange() {
    setState(() {
      _positions = _arrangedPositions();
      _updateScene();
    });
    fit();
  }

  /// Capture the complete scene, cropped around all cards, never the viewport.
  Future<Uint8List> capturePng() async {
    if (_exporting) throw StateError('正在导出，请稍候。');
    _exporting = true;
    try {
      await WidgetsBinding.instance.endOfFrame;
      final boundary = _captureKey.currentContext?.findRenderObject();
      if (boundary is! _SceneRenderBoundary) {
        throw StateError('画布尚未准备好，请稍后重试。');
      }
      final bounds = _nodeBounds.shift(-_scene.topLeft).inflate(54);
      // Bound memory for repositories with many trees while preserving all nodes.
      final ratio = math.min(
        math.min(2.0, math.sqrt(18000000 / (bounds.width * bounds.height))),
        14000 / math.max(bounds.width, bounds.height),
      );
      final image = await boundary.captureArea(bounds, ratio);
      try {
        final data = await image.toByteData(format: ui.ImageByteFormat.png);
        if (data == null) throw StateError('无法生成画布图像。');
        return data.buffer.asUint8List();
      } finally {
        image.dispose();
      }
    } finally {
      _exporting = false;
    }
  }

  void _startDrag(String id, DragStartDetails details) {
    _dragId = id;
    _dragStartGlobal = details.globalPosition;
    _dragStartPosition = _positions[id];
    setState(() => _dragging = true);
    if (id != 'repository') widget.onSelect(id);
  }

  void _updateDrag(String id, DragUpdateDetails details) {
    if (_dragId != id || _dragStartGlobal == null || _dragStartPosition == null)
      return;
    var point = _dragStartPosition! +
        (details.globalPosition - _dragStartGlobal!) / _scale;
    _verticalGuide = null;
    _horizontalGuide = null;
    if (_appearance['snapEnabled'] == true) {
      final grid = _number(_appearance['gridSize'], 20).clamp(8, 80).toDouble();
      point = Offset(
        (point.dx / grid).round() * grid,
        (point.dy / grid).round() * grid,
      );
      final snapped = snapMindMapNode(
        id: id,
        position: point,
        size: _nodeSize(id),
        others: {
          for (final entry in _positions.entries)
            if (entry.key != id) entry.key: entry.value & _nodeSize(entry.key),
        },
        threshold: 8 / _scale,
      );
      point = snapped.position;
      _verticalGuide = snapped.vertical;
      _horizontalGuide = snapped.horizontal;
    }
    setState(() => _positions[id] = point);
  }

  void _endDrag() {
    final oldScene = _scene;
    setState(() {
      _dragging = false;
      _dragId = null;
      _verticalGuide = null;
      _horizontalGuide = null;
      _updateScene();
    });
    _compensateOrigin(oldScene);
    _persist();
  }

  String _name(Map<String, dynamic> tree) {
    final name = _map(widget.layout['names'])[tree['id']];
    return name is String && name.isNotEmpty ? name : _baseName(tree['path']);
  }

  Future<void> _showMenu(Offset position, String? id) async {
    if (_exporting) return;
    Map<String, dynamic>? tree;
    for (final candidate in _worktrees) {
      if (candidate['id'] == id) tree = candidate;
    }
    if (tree != null) widget.onSelect(id!);
    final managed = _repo['managed'] == true;
    final unavailable = tree?['missing'] == true || tree?['error'] != null;
    final writable = managed &&
        tree != null &&
        tree['readOnly'] != true &&
        tree['locked'] != true &&
        !unavailable;
    final entries = <PopupMenuEntry<String>>[];
    void item(
      String action,
      String label,
      IconData icon, {
      bool enabled = true,
    }) {
      entries.add(
        PopupMenuItem<String>(
          value: action,
          enabled: enabled,
          height: 34,
          child: Row(
            children: [
              Icon(
                icon,
                size: 16,
                color: enabled
                    ? _color('branchColor')
                    : _color('labelColor').withValues(alpha: .45),
              ),
              const SizedBox(width: 10),
              Text(
                label,
                style: TextStyle(
                  fontSize: 12,
                  color: enabled
                      ? _color('titleColor')
                      : _color('labelColor').withValues(alpha: .45),
                ),
              ),
            ],
          ),
        ),
      );
    }

    if (tree != null) {
      item('select', '查看文件改动', Icons.subject_rounded);
      item('rename', '修改显示名称…', Icons.edit_outlined);
      entries.add(const PopupMenuDivider(height: 10));
      item(
        'open',
        '在 Finder 中打开',
        Icons.folder_open_rounded,
        enabled: !unavailable,
      );
      item('copyPath', '复制目录', Icons.copy_rounded);
      item(
        'copyBranch',
        '复制分支名',
        Icons.fork_right_rounded,
        enabled: tree['branch'] != null,
      );
      item(
        'copyHead',
        '复制提交编号',
        Icons.tag_rounded,
        enabled: (tree['head'] ?? '').toString().isNotEmpty,
      );
      entries.add(const PopupMenuDivider(height: 10));
      item(
        'create',
        '从此版本新建工作树…',
        Icons.add_rounded,
        enabled: managed &&
            !unavailable &&
            (tree['head'] ?? '').toString().isNotEmpty,
      );
      item(
        'stage',
        '选择并暂存文件…',
        Icons.add_box_outlined,
        enabled: writable &&
            _count(tree['unstaged']) + _count(tree['untracked']) > 0,
      );
      item(
        'commit',
        '提交已暂存内容…',
        Icons.check_circle_outline,
        enabled: writable && _count(tree['staged']) > 0,
      );
      item(
        'merge',
        '快进合并…',
        Icons.merge_rounded,
        enabled: managed && !unavailable && _worktrees.length > 1,
      );
      item(
        'remove',
        '检查并移除工作树…',
        Icons.delete_outline_rounded,
        enabled: writable && tree['main'] != true && tree['owner'] == 'desk',
      );
    } else {
      item('create', '新建工作树…', Icons.add_rounded, enabled: managed);
      if (id == 'repository') {
        item('copyPath', '复制仓库目录', Icons.copy_rounded);
        item('open', '在 Finder 中打开', Icons.folder_open_rounded);
      }
    }
    entries.add(const PopupMenuDivider(height: 10));
    item('fit', '适应画布', Icons.fit_screen_rounded);
    item('arrange', '自动排列', Icons.account_tree_outlined);
    item('refresh', '刷新 Git 状态', Icons.refresh_rounded);
    item('appearance', '外观设置…', Icons.palette_outlined);
    item('export', '导出全景 PDF…', Icons.ios_share_rounded);
    final overlay = Overlay.of(context).context.findRenderObject() as RenderBox;
    final action = await showMenu<String>(
      context: context,
      position: RelativeRect.fromRect(
        position & const Size(1, 1),
        Offset.zero & overlay.size,
      ),
      items: entries,
      color: _color('nodeBackground'),
      elevation: 8,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(10),
        side: BorderSide(
          color: _color('nodeBorderColor').withValues(alpha: .4),
        ),
      ),
    );
    if (!mounted || action == null) return;
    if (action == 'fit') {
      fit();
    } else if (action == 'arrange') {
      arrange();
    } else if (action == 'select' && id != null) {
      widget.onSelect(id);
    } else {
      widget.onAction(action, id == 'repository' ? null : id);
    }
  }

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        _viewport = Size(constraints.maxWidth, constraints.maxHeight);
        if (!_initialized && !_viewport.isEmpty) {
          _initialized = true;
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (!mounted) return;
            final saved = _map(widget.layout['viewport']);
            if (saved['zoom'] is num) {
              final scale = _number(
                saved['zoom'],
                1,
              ).clamp(_minZoom, _maxZoom).toDouble();
              _setTransform(
                scale,
                Offset(_number(saved['x']), _number(saved['y'])) +
                    _scene.topLeft * scale,
              );
            } else {
              fit();
            }
          });
        }
        return ColoredBox(
          color: _color('canvasBackground'),
          child: Stack(
            children: [
              Positioned.fill(
                child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onSecondaryTapDown: (details) =>
                      _showMenu(details.globalPosition, null),
                  child: InteractiveViewer(
                    transformationController: _transform,
                    constrained: false,
                    alignment: Alignment.topLeft,
                    boundaryMargin: const EdgeInsets.all(double.infinity),
                    minScale: _minZoom,
                    maxScale: _maxZoom,
                    panEnabled: !_dragging,
                    scaleEnabled: !_dragging,
                    trackpadScrollCausesScale: false,
                    onInteractionEnd: (_) => _persist(),
                    child: _SceneBoundary(
                      key: _captureKey,
                      child: SizedBox(
                        width: _scene.width,
                        height: _scene.height,
                        child: CustomPaint(
                          painter: _ScenePainter(
                            positions: Map.of(_positions),
                            scene: _scene,
                            treeSize: _treeSize,
                            repositorySize: _repositorySize,
                            appearance: _appearance,
                            verticalGuide: _verticalGuide,
                            horizontalGuide: _horizontalGuide,
                          ),
                          child: Stack(
                            clipBehavior: Clip.none,
                            children: [
                              _positionedNode('repository', _repositoryCard()),
                              for (final tree in _worktrees)
                                _positionedNode(
                                  tree['id'].toString(),
                                  _worktreeCard(tree),
                                ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
              Positioned(left: 20, right: 20, bottom: 16, child: _toolbar()),
            ],
          ),
        );
      },
    );
  }

  Widget _positionedNode(String id, Widget child) {
    final position = (_positions[id] ?? Offset.zero) - _scene.topLeft;
    final size = _nodeSize(id);
    return Positioned(
      left: position.dx,
      top: position.dy,
      width: size.width,
      height: size.height,
      child: Semantics(
        button: true,
        selected: widget.selectedId == id,
        child: MouseRegion(
          cursor: _dragging && _dragId == id
              ? SystemMouseCursors.grabbing
              : SystemMouseCursors.grab,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: id == 'repository' ? null : () => widget.onSelect(id),
            onSecondaryTapDown: (details) =>
                _showMenu(details.globalPosition, id),
            onPanStart: (details) => _startDrag(id, details),
            onPanUpdate: (details) => _updateDrag(id, details),
            onPanEnd: (_) => _endDrag(),
            onPanCancel: _endDrag,
            child: child,
          ),
        ),
      ),
    );
  }

  BoxDecoration _cardDecoration({
    bool selected = false,
    bool repository = false,
  }) {
    return BoxDecoration(
      color: _color(repository ? 'repositoryBackground' : 'nodeBackground'),
      borderRadius: BorderRadius.circular(
        _appearance['nodeShape'] == 'square'
            ? 0
            : repository
                ? 17
                : 12,
      ),
      border: Border.all(
        color: _color(selected ? 'branchColor' : 'nodeBorderColor'),
        width: selected ? 2 : 1,
      ),
      boxShadow: [
        BoxShadow(
          color: Colors.black.withValues(alpha: selected ? .10 : .045),
          blurRadius: selected ? 24 : 16,
          offset: const Offset(0, 6),
        ),
      ],
    );
  }

  Widget _repositoryCard() {
    return Container(
      decoration: _cardDecoration(repository: true),
      padding: const EdgeInsets.fromLTRB(17, 19, 17, 14),
      child: Column(
        children: [
          Container(
            width: 44,
            height: 44,
            decoration: BoxDecoration(
              color: _color('branchColor').withValues(alpha: .1),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Icon(
              Icons.account_tree_outlined,
              color: _color('branchColor'),
              size: 25,
            ),
          ),
          const SizedBox(height: 13),
          Text(
            '当前仓库',
            style: TextStyle(
              fontSize: 9,
              letterSpacing: 2,
              color: _color('labelColor'),
            ),
          ),
          const SizedBox(height: 6),
          Tooltip(
            message: _repo['name']?.toString() ?? '',
            child: Text(
              _repo['name']?.toString() ?? '本地仓库',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 19,
                fontWeight: FontWeight.w600,
                letterSpacing: -.5,
                color: _color('titleColor'),
              ),
            ),
          ),
          const SizedBox(height: 5),
          Text(
            '${_worktrees.length} 个并列工作树',
            style: TextStyle(fontSize: 10, color: _color('labelColor')),
          ),
          const Spacer(),
          Divider(
            height: 18,
            color: _color('nodeBorderColor').withValues(alpha: .35),
          ),
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(
                _repo['managed'] == true
                    ? Icons.circle
                    : Icons.lock_outline_rounded,
                size: _repo['managed'] == true ? 5 : 11,
                color: _color('statusColor'),
              ),
              const SizedBox(width: 6),
              Text(
                _repo['managed'] == true ? '管理模式' : '只读浏览',
                style: TextStyle(fontSize: 10, color: _color('statusColor')),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _worktreeCard(Map<String, dynamic> tree) {
    final selected = widget.selectedId == tree['id'];
    final main = tree['main'] == true;
    final head = tree['head']?.toString() ?? '';
    final dirty = _count(tree['staged']) +
            _count(tree['unstaged']) +
            _count(tree['untracked']) >
        0;
    final available = tree['error'] == null && tree['missing'] != true;
    final relation = tree['ahead'] == null || tree['behind'] == null
        ? '提交关系不可用'
        : '领先 ${tree['ahead']} · 落后 ${tree['behind']}';
    return Container(
      decoration: _cardDecoration(selected: selected),
      padding: const EdgeInsets.fromLTRB(16, 15, 16, 13),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 28,
                height: 28,
                decoration: BoxDecoration(
                  color: _color('branchColor').withValues(alpha: .085),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Icon(
                  main ? Icons.folder_outlined : Icons.fork_right_rounded,
                  size: 16,
                  color: _color('branchColor'),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Tooltip(
                  message: _name(tree),
                  child: Text(
                    _name(tree),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                      color: _color('titleColor'),
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 7),
              _tag(
                main
                    ? '主工作树'
                    : tree['owner'] == 'desk'
                        ? 'Desk 创建'
                        : '外部 / 未知',
              ),
            ],
          ),
          const SizedBox(height: 13),
          Row(
            children: [
              Icon(
                Icons.fork_right_rounded,
                size: 14,
                color: _color('branchColor'),
              ),
              const SizedBox(width: 5),
              Expanded(
                child: Text(
                  tree['branch']?.toString() ?? 'detached HEAD',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w600,
                    color: _color('branchColor'),
                  ),
                ),
              ),
              const SizedBox(width: 6),
              Text(
                head.isEmpty
                    ? '无提交'
                    : head.substring(0, math.min(8, head.length)),
                style: TextStyle(
                  fontSize: 9,
                  fontFamily: 'Menlo',
                  color: _color('commitColor'),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Tooltip(
            message: tree['path']?.toString() ?? '',
            child: Text(
              tree['path']?.toString() ?? '',
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 10,
                height: 1.5,
                color: _color('pathColor'),
              ),
            ),
          ),
          const Spacer(),
          Divider(
            height: 17,
            color: _color('nodeBorderColor').withValues(alpha: .28),
          ),
          if (available) ...[
            Row(
              children: [
                _countLabel(tree['staged'], '已暂存'),
                _countLabel(tree['unstaged'], '未暂存'),
                _countLabel(tree['untracked'], '未跟踪'),
              ],
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: Text(
                    relation,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 9, color: _color('statusColor')),
                  ),
                ),
                const SizedBox(width: 5),
                Icon(
                  Icons.circle,
                  size: 5,
                  color:
                      dirty ? const Color(0xffb88c4c) : _color('statusColor'),
                ),
                const SizedBox(width: 4),
                Text(
                  dirty ? '有本地修改' : '无未提交修改',
                  style: TextStyle(fontSize: 9, color: _color('statusColor')),
                ),
              ],
            ),
          ] else
            Row(
              children: [
                Icon(
                  Icons.error_outline_rounded,
                  size: 14,
                  color: _color('statusColor'),
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    tree['missing'] == true ? '目录缺失 · 点击查看' : '状态读取失败 · 点击查看',
                    style: TextStyle(
                      fontSize: 11,
                      color: _color('statusColor'),
                    ),
                  ),
                ),
              ],
            ),
          const SizedBox(height: 10),
          SizedBox(
            height: 19,
            child: Row(
              children: [
                if (tree['locked'] == true) ...[
                  _tag('已锁定', icon: Icons.lock_outline_rounded),
                  const SizedBox(width: 5),
                ],
                if (tree['missing'] == true) ...[
                  _tag('目录缺失'),
                  const SizedBox(width: 5),
                ],
                if (tree['readOnly'] == true)
                  _tag('只读', icon: Icons.visibility_outlined),
                if (tree['locked'] != true &&
                    tree['missing'] != true &&
                    tree['readOnly'] != true)
                  Text(
                    selected ? '已选择 · 在右侧查看详情' : '点击查看详情 · 拖动排列',
                    style: TextStyle(
                      fontSize: 9,
                      color: _color('labelColor').withValues(alpha: .7),
                    ),
                  ),
                const Spacer(),
                Icon(
                  Icons.more_horiz_rounded,
                  size: 16,
                  color: _color('labelColor').withValues(alpha: .65),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _tag(String text, {IconData? icon}) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 3),
        decoration: BoxDecoration(
          color: _color('labelColor').withValues(alpha: .06),
          borderRadius: BorderRadius.circular(4),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (icon != null) ...[
              Icon(icon, size: 10, color: _color('labelColor')),
              const SizedBox(width: 3),
            ],
            Text(
              text,
              style: TextStyle(
                fontSize: 8,
                height: 1.1,
                color: _color('labelColor'),
              ),
            ),
          ],
        ),
      );

  Widget _countLabel(dynamic count, String label) => Expanded(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.baseline,
          textBaseline: TextBaseline.alphabetic,
          children: [
            Text(
              '${_count(count)}',
              style: TextStyle(
                fontSize: 15,
                fontWeight: FontWeight.w600,
                color: _color('countColor'),
              ),
            ),
            const SizedBox(width: 5),
            Text(label,
                style: TextStyle(fontSize: 9, color: _color('labelColor'))),
          ],
        ),
      );

  Widget _toolbar() => Row(
        children: [
          if (_viewport.width > 660)
            Expanded(
              child: IgnorePointer(
                child: Text(
                  '拖动节点排列  ·  双指移动画布  ·  捏合缩放',
                  style: TextStyle(
                    fontSize: 10,
                    color: _color('labelColor').withValues(alpha: .75),
                  ),
                ),
              ),
            )
          else
            const Spacer(),
          Container(
            padding: const EdgeInsets.all(3),
            decoration: BoxDecoration(
              color: _color('nodeBackground'),
              border: Border.all(
                color: _color('nodeBorderColor').withValues(alpha: .45),
              ),
              borderRadius: BorderRadius.circular(10),
              boxShadow: [
                BoxShadow(
                  color: Colors.black.withValues(alpha: .04),
                  blurRadius: 15,
                  offset: const Offset(0, 3),
                ),
              ],
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                _tool('缩小', Icons.remove_rounded, () => zoom(1 / 1.2)),
                ValueListenableBuilder<Matrix4>(
                  valueListenable: _transform,
                  builder: (context, value, _) => SizedBox(
                    width: 42,
                    child: Text(
                      '${(_scale * 100).round()}%',
                      textAlign: TextAlign.center,
                      style:
                          TextStyle(fontSize: 10, color: _color('labelColor')),
                    ),
                  ),
                ),
                _tool('放大', Icons.add_rounded, () => zoom(1.2)),
                Container(
                  width: 1,
                  height: 18,
                  margin: const EdgeInsets.symmetric(horizontal: 4),
                  color: _color('nodeBorderColor').withValues(alpha: .3),
                ),
                _tool('适应全部节点', Icons.fit_screen_rounded, fit),
                _tool('自动排列', Icons.account_tree_outlined, arrange),
              ],
            ),
          ),
        ],
      );

  Widget _tool(String label, IconData icon, VoidCallback callback) => SizedBox(
        width: 32,
        height: 31,
        child: IconButton(
          onPressed: callback,
          tooltip: label,
          padding: EdgeInsets.zero,
          icon: Icon(icon, size: 18, color: _color('labelColor')),
        ),
      );
}

class _SceneBoundary extends SingleChildRenderObjectWidget {
  const _SceneBoundary({super.key, required super.child});

  @override
  RenderObject createRenderObject(BuildContext context) =>
      _SceneRenderBoundary();
}

class _SceneRenderBoundary extends RenderRepaintBoundary {
  Future<ui.Image> captureArea(Rect bounds, double pixelRatio) {
    final sceneLayer = layer;
    if (sceneLayer is! OffsetLayer) {
      throw StateError('画布尚未绘制，请稍后重试。');
    }
    return sceneLayer.toImage(bounds, pixelRatio: pixelRatio);
  }
}

class MindMapSnap {
  const MindMapSnap(this.position, {this.vertical, this.horizontal});
  final Offset position;
  final double? vertical;
  final double? horizontal;
}

/// Match nearby edges and centers without moving neighboring nodes.
MindMapSnap snapMindMapNode({
  required String id,
  required Offset position,
  required Size size,
  required Map<String, Rect> others,
  required double threshold,
}) {
  if (!position.dx.isFinite ||
      !position.dy.isFinite ||
      !size.width.isFinite ||
      !size.height.isFinite ||
      size.isEmpty ||
      !threshold.isFinite ||
      threshold <= 0) {
    return MindMapSnap(position);
  }
  final peers = others.keys.where((key) => key != id).toList()..sort();
  final offsets = [0.0, 0.0];
  final guides = <double?>[null, null];
  for (var axis = 0; axis < 2; axis++) {
    var bestDistance = double.infinity;
    var bestPreference = 3;
    for (final peerId in peers) {
      final peer = others[peerId]!;
      if (!peer.isFinite || peer.isEmpty) continue;
      for (final ownAnchor in [.5, 0.0, 1.0]) {
        for (final otherAnchor in [.5, 0.0, 1.0]) {
          final guide = axis == 0
              ? peer.left + peer.width * otherAnchor
              : peer.top + peer.height * otherAnchor;
          final own = axis == 0
              ? position.dx + size.width * ownAnchor
              : position.dy + size.height * ownAnchor;
          final delta = guide - own;
          final distance = delta.abs();
          final preference =
              ownAnchor == otherAnchor ? (ownAnchor == .5 ? 0 : 1) : 2;
          if (distance <= threshold &&
              (distance < bestDistance - 1e-7 ||
                  ((distance - bestDistance).abs() <= 1e-7 &&
                      preference < bestPreference))) {
            bestDistance = distance;
            bestPreference = preference;
            offsets[axis] = delta;
            guides[axis] = guide;
          }
        }
      }
    }
  }
  return MindMapSnap(
    position + Offset(offsets[0], offsets[1]),
    vertical: guides[0],
    horizontal: guides[1],
  );
}

class _ScenePainter extends CustomPainter {
  _ScenePainter({
    required this.positions,
    required this.scene,
    required this.treeSize,
    required this.repositorySize,
    required this.appearance,
    this.verticalGuide,
    this.horizontalGuide,
  });
  final Map<String, Offset> positions;
  final Rect scene;
  final Size treeSize;
  final Size repositorySize;
  final Map<String, dynamic> appearance;
  final double? verticalGuide;
  final double? horizontalGuide;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawRect(
      Offset.zero & size,
      Paint()..color = deskColor(appearance['canvasBackground']),
    );
    final dots = Paint()
      ..color = deskColor(appearance['nodeBorderColor']).withValues(alpha: .23)
      ..strokeWidth = 1.2
      ..strokeCap = StrokeCap.round;
    // Limit dot density for unusually sprawling saved layouts.
    final baseGrid = (appearance['gridSize'] as num).toDouble().clamp(
          8.0,
          80.0,
        );
    final grid = baseGrid *
        math.max(
          1,
          (math.sqrt(size.width * size.height / 60000) / baseGrid).ceil(),
        );
    final points = <Offset>[];
    for (var x = (-scene.left % grid); x < size.width; x += grid) {
      for (var y = (-scene.top % grid); y < size.height; y += grid) {
        points.add(Offset(x, y));
      }
    }
    canvas.drawPoints(ui.PointMode.points, points, dots);
    final repository = positions['repository'];
    if (repository == null) return;
    final source = (repository - scene.topLeft) & repositorySize;
    final edgePaint = Paint()
      ..color = deskColor(appearance['edgeColor'])
      ..strokeWidth = (appearance['edgeWidth'] as num).toDouble()
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round;
    for (final node in positions.entries) {
      if (node.key == 'repository') continue;
      final target = (node.value - scene.topLeft) & treeSize;
      final delta = target.center - source.center;
      final horizontal = delta.dx.abs() * (source.height + target.height) >=
          delta.dy.abs() * (source.width + target.width);
      final Offset from;
      final Offset to;
      if (horizontal) {
        from = Offset(
          delta.dx < 0 ? source.left : source.right,
          source.center.dy,
        );
        to = Offset(
          delta.dx < 0 ? target.right : target.left,
          target.center.dy,
        );
      } else {
        from = Offset(
          source.center.dx,
          delta.dy < 0 ? source.top : source.bottom,
        );
        to = Offset(
          target.center.dx,
          delta.dy < 0 ? target.bottom : target.top,
        );
      }
      final path = Path()..moveTo(from.dx, from.dy);
      switch (appearance['edgeType']) {
        case 'straight':
          path.lineTo(to.dx, to.dy);
        case 'step':
        case 'smoothstep':
          final middle1 = horizontal
              ? Offset((from.dx + to.dx) / 2, from.dy)
              : Offset(from.dx, (from.dy + to.dy) / 2);
          final middle2 = horizontal
              ? Offset(middle1.dx, to.dy)
              : Offset(to.dx, middle1.dy);
          if (appearance['edgeType'] == 'smoothstep') {
            _roundedCorner(path, from, middle1, middle2);
            _roundedCorner(path, middle1, middle2, to);
          } else {
            path.lineTo(middle1.dx, middle1.dy);
            path.lineTo(middle2.dx, middle2.dy);
          }
          path.lineTo(to.dx, to.dy);
        default:
          final distance =
              horizontal ? (to.dx - from.dx).abs() : (to.dy - from.dy).abs();
          final curve = math.max(60.0, distance * .5);
          final sign = horizontal
              ? (delta.dx < 0 ? -1.0 : 1.0)
              : (delta.dy < 0 ? -1.0 : 1.0);
          final control =
              horizontal ? Offset(curve * sign, 0) : Offset(0, curve * sign);
          path.cubicTo(
            from.dx + control.dx,
            from.dy + control.dy,
            to.dx - control.dx,
            to.dy - control.dy,
            to.dx,
            to.dy,
          );
      }
      _drawEdge(canvas, path, edgePaint);
      final handlePaint = Paint()..color = deskColor(appearance['edgeColor']);
      canvas.drawCircle(from, 2.8, handlePaint);
      canvas.drawCircle(to, 2.8, handlePaint);
    }
    final guidePaint = Paint()
      ..color = deskColor(appearance['branchColor']).withValues(alpha: .65)
      ..strokeWidth = 1
      ..style = PaintingStyle.stroke;
    if (verticalGuide != null) {
      final x = verticalGuide! - scene.left;
      _drawDashed(
        canvas,
        Path()
          ..moveTo(x, 0)
          ..lineTo(x, size.height),
        guidePaint,
        6,
        4,
      );
    }
    if (horizontalGuide != null) {
      final y = horizontalGuide! - scene.top;
      _drawDashed(
        canvas,
        Path()
          ..moveTo(0, y)
          ..lineTo(size.width, y),
        guidePaint,
        6,
        4,
      );
    }
  }

  void _roundedCorner(Path path, Offset before, Offset corner, Offset after) {
    final incoming = before - corner;
    final outgoing = after - corner;
    final radius = math.min(
      15.0,
      math.min(incoming.distance / 2, outgoing.distance / 2),
    );
    if (radius < .01) {
      path.lineTo(corner.dx, corner.dy);
      return;
    }
    final entry = corner + incoming / incoming.distance * radius;
    final exit = corner + outgoing / outgoing.distance * radius;
    path.lineTo(entry.dx, entry.dy);
    path.quadraticBezierTo(corner.dx, corner.dy, exit.dx, exit.dy);
  }

  void _drawEdge(Canvas canvas, Path path, Paint paint) {
    switch (appearance['edgePattern']) {
      case 'dashed':
        _drawDashed(canvas, path, paint, 8, 5);
      case 'dotted':
        _drawDashed(canvas, path, paint, 1, 6);
      default:
        canvas.drawPath(path, paint);
    }
  }

  void _drawDashed(
    Canvas canvas,
    Path path,
    Paint paint,
    double line,
    double gap,
  ) {
    for (final metric in path.computeMetrics()) {
      for (var distance = 0.0;
          distance < metric.length;
          distance += line + gap) {
        canvas.drawPath(
          metric.extractPath(
            distance,
            math.min(distance + line, metric.length),
          ),
          paint,
        );
      }
    }
  }

  @override
  bool shouldRepaint(covariant _ScenePainter oldDelegate) => true;
}
