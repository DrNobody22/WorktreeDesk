import 'package:flutter/material.dart';

import 'appearance.dart';

const _colorFields = <String, String>{
  'canvasBackground': '点阵区域背景',
  'chromeBackground': '上下栏背景',
  'nodeBackground': '工作树背景',
  'repositoryBackground': '中心仓库背景',
  'nodeBorderColor': '节点边框',
  'edgeColor': '连线颜色',
  'titleColor': '标题文字',
  'branchColor': '分支文字',
  'pathColor': '目录文字',
  'commitColor': '提交编号',
  'countColor': '文件数量',
  'labelColor': '说明与标签',
  'statusColor': '状态文字',
};

class AppearancePanel extends StatefulWidget {
  const AppearancePanel({
    super.key,
    required this.initialValue,
    required this.onPreview,
    required this.onSave,
    required this.onCancel,
  });

  final Map<String, dynamic> initialValue;
  final ValueChanged<Map<String, dynamic>> onPreview;
  final Future<void> Function(Map<String, dynamic>) onSave;
  final VoidCallback onCancel;

  @override
  State<AppearancePanel> createState() => _AppearancePanelState();
}

class _AppearancePanelState extends State<AppearancePanel> {
  late Map<String, dynamic> _draft;
  late Map<String, dynamic> _saved;
  late Map<String, dynamic> _lastPreview;
  final _controllers = <String, TextEditingController>{};
  bool _busy = false;
  String? _error;
  String? _savedMessage;

  @override
  void initState() {
    super.initState();
    _draft = {...defaultAppearance, ...widget.initialValue};
    _saved = Map<String, dynamic>.from(_draft);
    _lastPreview = Map<String, dynamic>.from(_draft);
    for (final key in _colorFields.keys) {
      _controllers[key] = TextEditingController(
        text: _draft[key].toString().toUpperCase(),
      );
    }
  }

  @override
  void dispose() {
    for (final controller in _controllers.values) {
      controller.dispose();
    }
    super.dispose();
  }

  bool _isColor(dynamic color) =>
      color is String && RegExp(r'^#[0-9a-fA-F]{6}$').hasMatch(color);

  bool _same(Map<String, dynamic> left, Map<String, dynamic> right) =>
      defaultAppearance.keys.every((key) {
        final a = left[key];
        final b = right[key];
        return a is String && b is String
            ? a.toLowerCase() == b.toLowerCase()
            : a == b;
      });

  bool get _invalid => _colorFields.keys.any((key) => !_isColor(_draft[key]));
  bool get _dirty => !_same(_draft, _saved);

  void _update(Map<String, dynamic> next, {bool replaceText = false}) {
    if (_busy) return;
    final preview = Map<String, dynamic>.from(next);
    for (final key in _colorFields.keys) {
      if (!_isColor(preview[key])) preview[key] = _lastPreview[key];
    }
    setState(() {
      _draft = Map<String, dynamic>.from(next);
      _lastPreview = preview;
      _error = null;
      _savedMessage = null;
      if (replaceText) {
        for (final key in _colorFields.keys) {
          _controllers[key]!.text = _draft[key].toString().toUpperCase();
        }
      }
    });
    widget.onPreview(Map<String, dynamic>.from(preview));
  }

  void _set(String key, dynamic value) => _update({..._draft, key: value});

  Future<void> _save() async {
    if (_busy || _invalid || !_dirty) return;
    final value = Map<String, dynamic>.from(_draft);
    for (final key in _colorFields.keys) {
      value[key] = (value[key] as String).toLowerCase();
    }
    setState(() {
      _busy = true;
      _error = null;
      _savedMessage = null;
    });
    try {
      await widget.onSave(value);
      if (!mounted) return;
      setState(() {
        _draft = Map<String, dynamic>.from(value);
        _saved = Map<String, dynamic>.from(value);
        _lastPreview = Map<String, dynamic>.from(value);
        _savedMessage = '已保存，所有仓库均使用此外观。';
      });
    } catch (error) {
      if (mounted) {
        setState(
          () => _error =
              '保存失败：${error.toString().replaceFirst(RegExp(r'^Exception:\s*'), '')} 草稿已保留。',
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _cancel() {
    if (_busy) return;
    widget.onPreview(Map<String, dynamic>.from(_saved));
    widget.onCancel();
  }

  Widget _section(
    String title,
    List<Widget> children, {
    String? subtitle,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 25),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Text(
              title,
              style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700),
            ),
            if (subtitle != null) ...[
              const Spacer(),
              Text(
                subtitle,
                style: const TextStyle(fontSize: 11, color: Color(0xff87917b)),
              ),
            ],
          ],
        ),
        const SizedBox(height: 12),
        ...children,
      ],
    ),
  );

  Widget _helper(String text) => Padding(
    padding: const EdgeInsets.only(top: 4),
    child: Text(
      text,
      style: const TextStyle(
        fontSize: 11,
        height: 1.6,
        color: Color(0xff7b866f),
      ),
    ),
  );

  Widget _colorRow(String key) {
    final valid = _isColor(_draft[key]);
    return Padding(
      padding: const EdgeInsets.only(bottom: 11),
      child: Row(
        children: [
          Expanded(
            child: Text(
              _colorFields[key]!,
              style: const TextStyle(fontSize: 12),
            ),
          ),
          Container(
            width: 24,
            height: 24,
            margin: const EdgeInsets.only(right: 9),
            decoration: BoxDecoration(
              color: deskColor(_lastPreview[key]),
              borderRadius: BorderRadius.circular(6),
              border: Border.all(color: const Color(0xffc7d0bc)),
            ),
          ),
          SizedBox(
            width: 107,
            child: Semantics(
              label: '${_colorFields[key]} HEX',
              child: TextField(
                controller: _controllers[key],
                enabled: !_busy,
                maxLength: 7,
                style: const TextStyle(
                  fontFamily: 'monospace',
                  fontSize: 12,
                  letterSpacing: .3,
                ),
                decoration: InputDecoration(
                  counterText: '',
                  isDense: true,
                  contentPadding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 11,
                  ),
                  semanticCounterText: '${_colorFields[key]} HEX',
                  hintText: '#26685B',
                  enabledBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(7),
                    borderSide: BorderSide(
                      color: valid
                          ? const Color(0xffd7dfce)
                          : const Color(0xffbd6053),
                    ),
                  ),
                ),
                onChanged: (value) => _set(key, value.toUpperCase()),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _select(String key, String label, Map<String, String> options) =>
      Padding(
        padding: const EdgeInsets.only(bottom: 11),
        child: Row(
          children: [
            Expanded(child: Text(label, style: const TextStyle(fontSize: 12))),
            SizedBox(
              width: 140,
              child: DropdownButtonFormField<String>(
                key: ValueKey('$key-${_draft[key]}'),
                initialValue: _draft[key] as String,
                isExpanded: true,
                style: const TextStyle(fontSize: 12, color: Color(0xff354b3b)),
                decoration: const InputDecoration(
                  isDense: true,
                  contentPadding: EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 10,
                  ),
                ),
                items: options.entries
                    .map(
                      (entry) => DropdownMenuItem(
                        value: entry.key,
                        child: Text(entry.value),
                      ),
                    )
                    .toList(),
                onChanged: _busy
                    ? null
                    : (value) {
                        if (value != null) _set(key, value);
                      },
              ),
            ),
          ],
        ),
      );

  Widget _slider(
    String key,
    String label,
    double min,
    double max,
    int divisions,
  ) => Column(
    children: [
      Row(
        children: [
          Text(label, style: const TextStyle(fontSize: 12)),
          const Spacer(),
          Text(
            '${_draft[key]} px',
            style: const TextStyle(fontSize: 11, color: Color(0xff7c8971)),
          ),
        ],
      ),
      SliderTheme(
        data: SliderTheme.of(context).copyWith(
          trackHeight: 3,
          thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 6),
          overlayShape: const RoundSliderOverlayShape(overlayRadius: 13),
        ),
        child: Slider(
          value: (_draft[key] as num).toDouble().clamp(min, max),
          min: min,
          max: max,
          divisions: divisions,
          onChanged: _busy
              ? null
              : (value) => _set(key, key == 'gridSize' ? value.round() : value),
        ),
      ),
    ],
  );

  Widget _preset(String name, Map<String, dynamic> appearance, double width) {
    final selected = _same(_draft, appearance);
    return SizedBox(
      width: width,
      child: Material(
        color: selected ? const Color(0xffedf4e8) : Colors.white,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(10),
          side: BorderSide(
            color: selected ? const Color(0xff759366) : const Color(0xffdde3d5),
          ),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: _busy
              ? null
              : () => _update(
                  Map<String, dynamic>.from(appearance),
                  replaceText: true,
                ),
          child: Padding(
            padding: const EdgeInsets.all(9),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                _AppearancePreview(appearance: appearance),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        name,
                        style: const TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                    if (selected)
                      const Icon(
                        Icons.check_circle,
                        size: 13,
                        color: Color(0xff658952),
                      ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => Material(
    color: const Color(0xfffffefa),
    child: DecoratedBox(
      decoration: const BoxDecoration(
        border: Border(left: BorderSide(color: Color(0xffdce3d3))),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(24, 24, 12, 0),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        '个性化你的桌面',
                        style: TextStyle(
                          fontSize: 10,
                          letterSpacing: 1,
                          color: Color(0xff8b997e),
                        ),
                      ),
                      const SizedBox(height: 6),
                      Row(
                        children: [
                          const Text(
                            '外观设置',
                            style: TextStyle(
                              fontSize: 20,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          const SizedBox(width: 10),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 7,
                              vertical: 3,
                            ),
                            decoration: BoxDecoration(
                              color: const Color(0xffeef3e8),
                              borderRadius: BorderRadius.circular(5),
                            ),
                            child: Text(
                              _dirty ? '预览中' : '已保存',
                              style: const TextStyle(
                                fontSize: 10,
                                color: Color(0xff769164),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
                IconButton(
                  tooltip: '关闭并取消未保存更改',
                  onPressed: _busy ? null : _cancel,
                  icon: const Icon(Icons.close, size: 18),
                ),
              ],
            ),
          ),
          const Padding(
            padding: EdgeInsets.fromLTRB(24, 12, 24, 20),
            child: Text(
              '实时预览。保存后用于这台 Mac 上的所有仓库。',
              style: TextStyle(
                fontSize: 12,
                height: 1.6,
                color: Color(0xff7f8a73),
              ),
            ),
          ),
          const Divider(height: 1, color: Color(0xffe5e9dd)),
          Expanded(
            child: SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(24, 22, 24, 22),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  _section('选择预设', [
                    LayoutBuilder(
                      builder: (context, constraints) => Wrap(
                        spacing: 10,
                        runSpacing: 10,
                        children: appearancePresets.entries
                            .map(
                              (entry) => _preset(
                                entry.key,
                                entry.value,
                                (constraints.maxWidth - 10) / 2,
                              ),
                            )
                            .toList(),
                      ),
                    ),
                  ], subtitle: '也可以自由调整'),
                  _section('区域背景', [
                    _colorRow('canvasBackground'),
                    _colorRow('chromeBackground'),
                    _helper('点阵区域独立调色；上下栏对应标题区和底部工具栏。'),
                  ]),
                  _section('节点', [
                    _colorRow('nodeBackground'),
                    _colorRow('repositoryBackground'),
                    _colorRow('nodeBorderColor'),
                    _select('nodeShape', '节点形状', {
                      'rounded': '圆角',
                      'square': '方角',
                    }),
                  ]),
                  _section('连线', [
                    _colorRow('edgeColor'),
                    _select('edgeType', '线路形状', {
                      'bezier': '曲线',
                      'straight': '直线',
                      'step': '折线',
                      'smoothstep': '圆角折线',
                    }),
                    _select('edgePattern', '线条样式', {
                      'solid': '实线',
                      'dashed': '虚线',
                      'dotted': '点线',
                    }),
                    const SizedBox(height: 6),
                    _slider('edgeWidth', '线条粗细', 1, 5, 8),
                  ]),
                  _section('文字颜色', [
                    for (final key in _colorFields.keys.skip(6)) _colorRow(key),
                  ]),
                  _section('拖动时磁吸', [
                    Row(
                      children: [
                        const Expanded(
                          child: Text(
                            '吸附网格与邻近节点',
                            style: TextStyle(fontSize: 12),
                          ),
                        ),
                        Switch.adaptive(
                          value: _draft['snapEnabled'] == true,
                          onChanged: _busy
                              ? null
                              : (value) => _set('snapEnabled', value),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    _slider('gridSize', '网格间距', 8, 80, 72),
                    _helper('靠近节点时显示对齐辅助线。设置变化不会重新排列已有节点。'),
                  ]),
                  TextButton.icon(
                    onPressed: _busy
                        ? null
                        : () => _update(
                            Map<String, dynamic>.from(defaultAppearance),
                            replaceText: true,
                          ),
                    icon: const Icon(Icons.restart_alt, size: 16),
                    label: const Text('恢复默认外观', style: TextStyle(fontSize: 12)),
                  ),
                ],
              ),
            ),
          ),
          Container(
            padding: const EdgeInsets.fromLTRB(24, 16, 24, 20),
            decoration: const BoxDecoration(
              color: Color(0xfffafbf6),
              border: Border(top: BorderSide(color: Color(0xffe1e7d9))),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (_invalid || _error != null || _savedMessage != null)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: Text(
                      _invalid
                          ? '颜色请填写完整的 HEX，例如 #26685B。'
                          : _error ?? _savedMessage!,
                      style: TextStyle(
                        fontSize: 11,
                        height: 1.6,
                        color: _invalid || _error != null
                            ? const Color(0xffac493d)
                            : const Color(0xff6b8759),
                      ),
                    ),
                  ),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton(
                        onPressed: _busy ? null : _cancel,
                        child: const Text('取消'),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: FilledButton(
                        onPressed: _busy || _invalid || !_dirty ? null : _save,
                        child: Text(_busy ? '正在保存…' : '保存外观'),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    ),
  );
}

class _AppearancePreview extends StatelessWidget {
  const _AppearancePreview({required this.appearance});

  final Map<String, dynamic> appearance;

  @override
  Widget build(BuildContext context) => Container(
    height: 54,
    clipBehavior: Clip.hardEdge,
    decoration: BoxDecoration(
      color: deskColor(appearance['canvasBackground']),
      borderRadius: BorderRadius.circular(5),
    ),
    child: Column(
      children: [
        Container(height: 5, color: deskColor(appearance['chromeBackground'])),
        Expanded(
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 8),
            child: Row(
              children: [
                Container(
                  width: 23,
                  height: 19,
                  decoration: BoxDecoration(
                    color: deskColor(appearance['repositoryBackground']),
                    border: Border.all(
                      color: deskColor(appearance['nodeBorderColor']),
                    ),
                    borderRadius: BorderRadius.circular(
                      appearance['nodeShape'] == 'square' ? 0 : 4,
                    ),
                  ),
                ),
                Expanded(
                  child: Container(
                    height: 1.5,
                    color: deskColor(appearance['edgeColor']),
                  ),
                ),
                Container(
                  width: 39,
                  height: 27,
                  padding: const EdgeInsets.all(5),
                  decoration: BoxDecoration(
                    color: deskColor(appearance['nodeBackground']),
                    border: Border.all(
                      color: deskColor(appearance['nodeBorderColor']),
                    ),
                    borderRadius: BorderRadius.circular(
                      appearance['nodeShape'] == 'square' ? 0 : 4,
                    ),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Container(
                        height: 3,
                        color: deskColor(appearance['titleColor']),
                      ),
                      const SizedBox(height: 4),
                      Container(
                        height: 2,
                        width: 17,
                        color: deskColor(appearance['labelColor']),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
        Container(height: 5, color: deskColor(appearance['chromeBackground'])),
      ],
    ),
  );
}
