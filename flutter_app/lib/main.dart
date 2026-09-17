import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'appearance.dart';
import 'appearance_panel.dart';
import 'desk_api.dart';
import 'dialogs.dart';
import 'git_setup.dart';
import 'inspector.dart';
import 'mind_map.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const WorktreeDeskApp());
}

typedef Json = Map<String, dynamic>;

class WorktreeDeskApp extends StatelessWidget {
  const WorktreeDeskApp({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Worktree Desk',
    debugShowCheckedModeBanner: false,
    locale: const Locale('zh', 'CN'),
    supportedLocales: const [Locale('zh', 'CN'), Locale('en', 'US')],
    localizationsDelegates: GlobalMaterialLocalizations.delegates,
    theme: ThemeData(
      useMaterial3: true,
      brightness: Brightness.light,
      colorScheme: ColorScheme.fromSeed(
        seedColor: const Color(0xff426b57),
        surface: const Color(0xfffbfcf8),
      ),
      scaffoldBackgroundColor: const Color(0xfff6f7f1),
      fontFamily: '.AppleSystemUIFont',
      dividerColor: const Color(0xffdce3d7),
      inputDecorationTheme: InputDecorationTheme(
        isDense: true,
        filled: true,
        fillColor: Colors.white,
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(9),
          borderSide: const BorderSide(color: Color(0xffced8c8)),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(9),
          borderSide: const BorderSide(color: Color(0xffced8c8)),
        ),
      ),
      tooltipTheme: const TooltipThemeData(
        waitDuration: Duration(milliseconds: 550),
      ),
    ),
    home: GitSetupGate(
      builder: (gitExecutable) =>
          DeskHome(api: DeskApi(gitExecutable: gitExecutable)),
    ),
  );
}

class DeskHome extends StatefulWidget {
  const DeskHome({super.key, this.api});
  final DeskApi? api;
  @override
  State<DeskHome> createState() => _DeskHomeState();
}

class _DeskHomeState extends State<DeskHome> {
  late final DeskApi api;
  final GlobalKey<MindMapState> mapKey = GlobalKey<MindMapState>();
  List<Json> repos = [];
  Json? snapshot;
  Json layout = {
    'positions': <String, dynamic>{},
    'names': <String, dynamic>{},
  };
  Json appearance = Map.of(defaultAppearance),
      savedAppearance = Map.of(defaultAppearance);
  String? repoId, selectedId;
  String? error;
  String saveStatus = '布局已保存';
  bool starting = true,
      loading = false,
      busy = false,
      appearanceOpen = false,
      exporting = false;
  int generation = 0;
  Timer? layoutTimer;
  Future<void> saveQueue = Future.value();
  String? pendingRepo;
  Json? pendingLayout;
  Json? get repo =>
      snapshot?['repo'] as Json? ??
      repos.where((r) => r['id'] == repoId).firstOrNull;
  List<Json> get worktrees =>
      (snapshot?['worktrees'] as List? ?? []).cast<Json>();
  Json? get selected =>
      worktrees.where((w) => w['id'] == selectedId).firstOrNull;

  @override
  void initState() {
    super.initState();
    api = widget.api ?? DeskApi();
    DeskApi.native.setMethodCallHandler((call) async {
      if (call.method == 'quitRequested') {
        if (busy || exporting || loading || starting) {
          message('请等待当前操作完成后退出');
          return false;
        }
        try {
          await flushLayout();
          await api.shutdown();
          return true;
        } catch (e) {
          if (mounted) setState(() => error = '$e');
          return false;
        }
      }
      if (call.method == 'refreshRequested') {
        await refresh();
        return null;
      }
      return null;
    });
    unawaited(initialize());
  }

  @override
  void dispose() {
    layoutTimer?.cancel();
    DeskApi.native.setMethodCallHandler(null);
    super.dispose();
  }

  Future<void> initialize() async {
    setState(() {
      starting = true;
      error = null;
    });
    try {
      await api.start();
      final values = await Future.wait([
        api.request('/api/repos'),
        api.request('/api/appearance'),
      ]);
      if (!mounted) return;
      repos = (values[0]['repos'] as List).cast<Json>();
      appearance = Map<String, dynamic>.from(values[1]);
      savedAppearance = Map.of(appearance);
      error = values[0]['warning'] as String? ?? api.warning;
      setState(() => starting = false);
      if (repos.isNotEmpty) await chooseRepo(repos.first['id']);
    } catch (e) {
      if (mounted)
        setState(() {
          starting = false;
          error = '$e';
        });
    }
  }

  void message(String text) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(text),
        behavior: SnackBarBehavior.floating,
        width: 520,
      ),
    );
  }

  Future<void> run(Future<void> Function() task) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await task();
    } catch (e) {
      if (mounted) setState(() => error = '$e');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> chooseRepo(String id) async {
    if (id == repoId && snapshot != null) return;
    try {
      await flushLayout();
    } catch (e) {
      if (mounted) setState(() => error = '$e');
      return;
    }
    if (!mounted) return;
    setState(() {
      repoId = id;
      snapshot = null;
      selectedId = null;
    });
    await refresh(withLayout: true);
  }

  Future<void> refresh({bool withLayout = false}) async {
    final id = repoId;
    if (id == null || starting) return;
    final request = ++generation;
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final result = await api.request('/api/repos/$id/snapshot');
      final nextLayout = withLayout
          ? await api.request('/api/repos/$id/layout')
          : layout;
      if (!mounted || request != generation) return;
      setState(() {
        snapshot = Map<String, dynamic>.from(result);
        layout = Map<String, dynamic>.from(nextLayout);
        repos = repos
            .map(
              (r) =>
                  r['id'] == id ? Map<String, dynamic>.from(result['repo']) : r,
            )
            .toList();
        if (!worktrees.any((w) => w['id'] == selectedId)) selectedId = null;
      });
    } catch (e) {
      if (mounted && request == generation)
        setState(() {
          snapshot = null;
          error = '$e';
        });
    } finally {
      if (mounted && request == generation) setState(() => loading = false);
    }
  }

  void updateLayout(Json value) {
    layout = value;
    pendingRepo = repoId;
    pendingLayout = value;
    setState(() => saveStatus = '正在保存布局…');
    layoutTimer?.cancel();
    layoutTimer = Timer(const Duration(milliseconds: 400), () {
      unawaited(
        flushLayout().catchError((Object e) {
          if (mounted)
            setState(() {
              error = '$e';
              saveStatus = '布局保存失败';
            });
        }),
      );
    });
  }

  Future<void> flushLayout() async {
    layoutTimer?.cancel();
    final id = pendingRepo, value = pendingLayout;
    if (id == null || value == null) {
      await saveQueue;
      return;
    }
    pendingRepo = null;
    pendingLayout = null;
    final next = saveQueue.catchError((Object _) {}).then((_) async {
      try {
        await api.request('/api/repos/$id/layout', method: 'PUT', body: value);
        if (mounted && pendingLayout == null)
          setState(() => saveStatus = '布局已保存');
      } catch (e) {
        if (pendingLayout == null) {
          pendingRepo = id;
          pendingLayout = value;
        }
        rethrow;
      }
    });
    saveQueue = next;
    await next;
  }

  Future<void> addRepo() async {
    await run(() async {
      final path = await DeskApi.native.invokeMethod<String>('pickDirectory');
      if (path == null || path.isEmpty) return;
      final result = await api.request(
        '/api/repos',
        method: 'POST',
        body: {'path': path},
      );
      final list = await api.request('/api/repos');
      if (!mounted) return;
      setState(() => repos = (list['repos'] as List).cast<Json>());
      await chooseRepo(result['repo']['id']);
      message('已添加本地仓库，默认只读浏览');
    });
  }

  Future<bool> confirm(String title, String content, String button) async =>
      await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(title),
          content: SizedBox(width: 470, child: SelectableText(content)),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('取消'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(context, true),
              child: Text(button),
            ),
          ],
        ),
      ) ??
      false;

  Future<void> manageRepo() async {
    final current = repo;
    if (current == null) return;
    final enabled = current['managed'] == true;
    if (!await confirm(
      enabled ? '切换为只读浏览' : '启用仓库管理',
      enabled
          ? '关闭此仓库的 Git 写操作权限，继续查看文件与调整布局。'
          : '${current['path']}\n\n允许创建、暂存、提交、快进合并与安全移除。每次操作仍需预览并确认。请先暂停正在修改相关目录的任务。',
      enabled ? '切换为只读' : '确认启用管理',
    ))
      return;
    await run(() async {
      await api.request(
        '/api/repos/${current['id']}',
        method: 'PATCH',
        body: {'managed': !enabled},
      );
      await refresh();
    });
  }

  Future<void> forgetRepo() async {
    final id = repoId;
    if (id == null) return;
    if (!await confirm('从列表取消显示', '只移除本程序中的仓库记录。磁盘文件、工作树和分支都会保留。', '仅取消显示'))
      return;
    await run(() async {
      await flushLayout();
      await api.request('/api/repos/$id', method: 'DELETE');
      if (!mounted) return;
      setState(() {
        repos.removeWhere((r) => r['id'] == id);
        repoId = null;
        snapshot = null;
        selectedId = null;
      });
      if (repos.isNotEmpty) await chooseRepo(repos.first['id']);
    });
  }

  Future<void> action(String name, String? id) async {
    if (busy || loading || exporting) return;
    if (name == 'refresh') {
      await refresh();
      return;
    }
    if (name == 'appearance') {
      setState(() => appearanceOpen = true);
      return;
    }
    if (name == 'fit') {
      mapKey.currentState?.fit();
      return;
    }
    if (name == 'arrange') {
      mapKey.currentState?.arrange();
      return;
    }
    if (name == 'export') {
      await exportPdf();
      return;
    }
    final tree = worktrees.where((w) => w['id'] == id).firstOrNull;
    if (id == null && name == 'copyPath' && repo != null) {
      await Clipboard.setData(ClipboardData(text: '${repo!['path']}'));
      message('已复制仓库目录');
      return;
    }
    if (id == null && name == 'open') {
      final main = worktrees.where((w) => w['main'] == true).firstOrNull;
      if (main != null) await action('open', main['id']);
      return;
    }
    if (name == 'select' || name == 'actions') {
      setState(() => selectedId = id);
      return;
    }
    if (name.startsWith('copy') && tree != null) {
      final field = {
        'copyPath': 'path',
        'copyBranch': 'branch',
        'copyHead': 'head',
      }[name];
      await Clipboard.setData(ClipboardData(text: '${tree[field] ?? ''}'));
      message('已复制');
      return;
    }
    if (name == 'open' && tree != null) {
      await run(() async {
        await api.request(
          '/api/open',
          method: 'POST',
          body: {'repoId': repoId, 'worktreeId': id},
        );
      });
      return;
    }
    if (name == 'rename' && tree != null) {
      final value = await showTextEntry(
        context,
        title: '修改显示名称',
        initialValue: '${layout['names']?[id] ?? tree['branch'] ?? '工作树'}',
      );
      if (value != null && value.trim().isNotEmpty)
        updateLayout({
          ...layout,
          'names': {...(layout['names'] as Map), id!: value.trim()},
        });
      return;
    }
    if (snapshot == null ||
        !{'create', 'stage', 'commit', 'merge', 'remove'}.contains(name))
      return;
    setState(() => busy = true);
    try {
      await showActionDialog(
        context,
        api: api,
        snapshot: snapshot!,
        action: name,
        worktreeId: id,
        start: tree?['branch'] as String? ?? tree?['head'] as String?,
        onChanged: refresh,
      );
    } catch (e) {
      if (mounted) setState(() => error = '$e');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> exportPdf() async {
    if (mapKey.currentState == null || exporting) return;
    setState(() => exporting = true);
    try {
      final bytes = await mapKey.currentState!.capturePng();
      final path = await DeskApi.native.invokeMethod<String>('exportPdf', {
        'png': bytes,
        'suggestedName': '${repo?['name'] ?? 'Worktree Desk'}-工作树全景.pdf',
        'title': '${repo?['name'] ?? 'Worktree Desk'} · 工作树全景',
        'repoPath': repo?['path'] ?? '',
        'base': repo?['base'] ?? '未选择',
        'updatedAt': snapshot?['updatedAt'] ?? '',
        'exportedAt': DateTime.now().toIso8601String(),
      });
      if (path != null) message('已导出全景 PDF：$path');
    } catch (e) {
      if (mounted) setState(() => error = '$e');
    } finally {
      if (mounted) setState(() => exporting = false);
    }
  }

  Future<void> showLogs() async {
    await run(() async {
      final data = await api.request('/api/logs');
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('操作记录'),
          content: SizedBox(
            width: 650,
            height: 450,
            child: (data['entries'] as List).isEmpty
                ? const Center(child: Text('还没有通过本应用执行的 Git 操作'))
                : ListView(
                    children: [
                      for (final row in data['entries'])
                        ListTile(
                          leading: Icon(
                            row['ok'] == true
                                ? Icons.check_circle_outline
                                : Icons.error_outline,
                            color: row['ok'] == true
                                ? Colors.green
                                : Colors.orange,
                          ),
                          title: Text(
                            '${{'create': '创建工作树', 'stage': '暂存', 'commit': '提交', 'merge': '快进合并', 'remove': '移除工作树'}[row['action']] ?? row['action']} · ${row['time']}',
                          ),
                          subtitle: Text(
                            '${row['message']}\n退出状态：${row['exitCode']}',
                          ),
                        ),
                    ],
                  ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: const Text('关闭'),
            ),
          ],
        ),
      );
    });
  }

  @override
  Widget build(BuildContext context) {
    final chrome = deskColor(appearance['chromeBackground']);
    final blocked = busy || loading || starting || exporting;
    return CallbackShortcuts(
      bindings: {
        const SingleActivator(LogicalKeyboardKey.keyR, meta: true): () {
          if (!blocked) unawaited(refresh());
        },
        const SingleActivator(LogicalKeyboardKey.keyO, meta: true): () {
          if (!blocked) unawaited(addRepo());
        },
        const SingleActivator(LogicalKeyboardKey.digit0, meta: true): () =>
            mapKey.currentState?.fit(),
      },
      child: Focus(
        autofocus: true,
        child: Scaffold(
          body: Column(
            children: [
              Container(
                height: 72,
                padding: const EdgeInsets.symmetric(horizontal: 22),
                color: chrome,
                child: Row(
                  children: [
                    Container(
                      width: 38,
                      height: 38,
                      decoration: BoxDecoration(
                        color: const Color(0xff426b57),
                        borderRadius: BorderRadius.circular(11),
                      ),
                      child: const Icon(
                        Icons.account_tree_outlined,
                        color: Colors.white,
                        size: 23,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Worktree Desk',
                          style: TextStyle(
                            fontSize: 19,
                            fontWeight: FontWeight.w700,
                            color: deskColor(appearance['titleColor']),
                          ),
                        ),
                        Text(
                          '本地工作树桌面',
                          style: TextStyle(
                            fontSize: 11,
                            color: deskColor(appearance['labelColor']),
                          ),
                        ),
                      ],
                    ),
                    const Spacer(),
                    _topButton(
                      Icons.palette_outlined,
                      '外观',
                      blocked
                          ? null
                          : () => setState(() {
                              if (appearanceOpen)
                                appearance = Map.of(savedAppearance);
                              appearanceOpen = !appearanceOpen;
                            }),
                    ),
                    const SizedBox(width: 8),
                    _topButton(
                      Icons.refresh,
                      '刷新状态',
                      blocked || repoId == null
                          ? null
                          : () => unawaited(refresh()),
                    ),
                    const SizedBox(width: 8),
                    IconButton(
                      tooltip: '操作记录',
                      onPressed: blocked ? null : () => unawaited(showLogs()),
                      icon: const Icon(Icons.history, size: 20),
                    ),
                    const SizedBox(width: 14),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 7,
                      ),
                      decoration: BoxDecoration(
                        color: Colors.white.withValues(alpha: .45),
                        borderRadius: BorderRadius.circular(20),
                      ),
                      child: const Row(
                        children: [
                          Icon(Icons.circle, size: 6, color: Color(0xff5c8665)),
                          SizedBox(width: 7),
                          Text(
                            '仅在本机运行',
                            style: TextStyle(
                              fontSize: 11,
                              color: Color(0xff42634f),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
              if (error != null)
                Material(
                  color: const Color(0xfffff0e8),
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(16, 5, 6, 5),
                    child: Row(
                      children: [
                        const Icon(
                          Icons.info_outline,
                          size: 18,
                          color: Color(0xff9b502c),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: SelectableText(
                            error!,
                            style: const TextStyle(fontSize: 12),
                          ),
                        ),
                        IconButton(
                          tooltip: '关闭提示',
                          onPressed: () => setState(() => error = null),
                          icon: const Icon(Icons.close, size: 16),
                        ),
                      ],
                    ),
                  ),
                ),
              if (loading || starting)
                const LinearProgressIndicator(minHeight: 2),
              Expanded(
                child: Row(
                  children: [
                    _sidebar(blocked),
                    const VerticalDivider(width: 1),
                    Expanded(
                      child: Column(
                        children: [
                          Container(
                            height: 66,
                            padding: const EdgeInsets.symmetric(horizontal: 23),
                            color: const Color(0xfffbfcf8),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Column(
                                    mainAxisAlignment: MainAxisAlignment.center,
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      const Text(
                                        '工作树全景',
                                        style: TextStyle(
                                          fontSize: 18,
                                          fontWeight: FontWeight.w600,
                                        ),
                                      ),
                                      const SizedBox(height: 3),
                                      Text(
                                        snapshot == null
                                            ? '让每个任务都有清晰的位置'
                                            : '${worktrees.length} 个工作树 · 拖动节点整理你的工作空间',
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: const TextStyle(
                                          fontSize: 11,
                                          color: Color(0xff6e7e70),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                                const SizedBox(width: 8),
                                IconButton(
                                  tooltip: '导出全景 PDF',
                                  onPressed: blocked || snapshot == null
                                      ? null
                                      : () => unawaited(exportPdf()),
                                  icon: Icon(
                                    exporting
                                        ? Icons.hourglass_top
                                        : Icons.picture_as_pdf_outlined,
                                    size: 19,
                                  ),
                                ),
                                const SizedBox(width: 7),
                                FilledButton.icon(
                                  onPressed:
                                      blocked ||
                                          snapshot == null ||
                                          repo?['managed'] != true
                                      ? null
                                      : () => unawaited(action('create', null)),
                                  icon: const Icon(Icons.add, size: 17),
                                  label: const Text('新建工作树'),
                                ),
                              ],
                            ),
                          ),
                          Expanded(
                            child: snapshot != null
                                ? AbsorbPointer(
                                    absorbing: busy || exporting,
                                    child: MindMap(
                                      key: mapKey,
                                      snapshot: snapshot!,
                                      layout: layout,
                                      appearance: appearance,
                                      selectedId: selectedId,
                                      onSelect: (id) =>
                                          setState(() => selectedId = id),
                                      onLayoutChanged: updateLayout,
                                      onAction: (a, id) =>
                                          unawaited(action(a, id)),
                                    ),
                                  )
                                : _empty(),
                          ),
                        ],
                      ),
                    ),
                    if (appearanceOpen) ...[
                      const VerticalDivider(width: 1),
                      SizedBox(
                        width: 330,
                        child: AppearancePanel(
                          initialValue: savedAppearance,
                          onPreview: (value) =>
                              setState(() => appearance = value),
                          onSave: (value) async {
                            final saved = await api.request(
                              '/api/appearance',
                              method: 'PUT',
                              body: value,
                            );
                            if (mounted)
                              setState(() {
                                appearance = Map<String, dynamic>.from(saved);
                                savedAppearance = Map.of(appearance);
                                appearanceOpen = false;
                              });
                          },
                          onCancel: () => setState(() {
                            appearance = Map.of(savedAppearance);
                            appearanceOpen = false;
                          }),
                        ),
                      ),
                    ] else if (selected != null) ...[
                      const VerticalDivider(width: 1),
                      SizedBox(
                        width: 355,
                        child: Inspector(
                          key: ValueKey('$repoId:$selectedId'),
                          api: api,
                          snapshot: snapshot!,
                          worktree: selected!,
                          name: layout['names']?[selectedId] as String?,
                          busy: blocked,
                          onClose: () => setState(() => selectedId = null),
                          onAction: (a) => unawaited(action(a, selectedId)),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              Container(
                height: 34,
                color: chrome,
                padding: const EdgeInsets.symmetric(horizontal: 18),
                child: Row(
                  children: [
                    Icon(
                      Icons.circle,
                      size: 6,
                      color: deskColor(appearance['statusColor']),
                    ),
                    const SizedBox(width: 7),
                    Text(
                      loading
                          ? '正在读取 Git…'
                          : snapshot == null
                          ? '等待仓库'
                          : '已读取本机 Git 状态',
                      style: TextStyle(
                        fontSize: 11,
                        color: deskColor(appearance['statusColor']),
                      ),
                    ),
                    const SizedBox(width: 15),
                    Text(
                      snapshot == null
                          ? '离线可用'
                          : '更新于 ${_time(snapshot!['updatedAt'])}',
                      style: TextStyle(
                        fontSize: 11,
                        color: deskColor(appearance['labelColor']),
                      ),
                    ),
                    const Spacer(),
                    if (snapshot != null) ...[
                      Text(
                        saveStatus,
                        style: TextStyle(
                          fontSize: 11,
                          color: deskColor(appearance['labelColor']),
                        ),
                      ),
                      const SizedBox(width: 24),
                      Text(
                        '比较基准 ',
                        style: TextStyle(
                          fontSize: 11,
                          color: deskColor(appearance['labelColor']),
                        ),
                      ),
                      SizedBox(
                        width: 150,
                        child: DropdownButtonHideUnderline(
                          child: DropdownButton<String>(
                            isDense: true,
                            isExpanded: true,
                            value: repo?['base'] as String? ?? '',
                            style: TextStyle(
                              fontSize: 11,
                              color: deskColor(appearance['titleColor']),
                            ),
                            items: [
                              const DropdownMenuItem(
                                value: '',
                                child: Text('未选择'),
                              ),
                              ...(snapshot!['branches'] as List).map(
                                (b) => DropdownMenuItem(
                                  value: b as String,
                                  child: Text(
                                    b,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                              ),
                            ],
                            onChanged: blocked
                                ? null
                                : (v) => unawaited(
                                    run(() async {
                                      await api.request(
                                        '/api/repos/$repoId',
                                        method: 'PATCH',
                                        body: {'base': v == '' ? null : v},
                                      );
                                      await refresh();
                                    }),
                                  ),
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _topButton(IconData icon, String text, VoidCallback? callback) =>
      TextButton.icon(
        onPressed: callback,
        icon: Icon(icon, size: 18),
        label: Text(text, style: const TextStyle(fontSize: 12)),
      );
  String _time(dynamic value) {
    final t = DateTime.tryParse('$value')?.toLocal();
    return t == null
        ? ''
        : '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}:${t.second.toString().padLeft(2, '0')}';
  }

  Widget _sidebar(bool blocked) => Container(
    width: 210,
    color: const Color(0xfff5f7f1),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(20, 22, 14, 12),
          child: Row(
            children: [
              const Text(
                '我的仓库',
                style: TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w600,
                  color: Color(0xff7b8778),
                  letterSpacing: 1,
                ),
              ),
              const Spacer(),
              IconButton(
                tooltip: '添加本地仓库 ⌘O',
                visualDensity: VisualDensity.compact,
                onPressed: blocked ? null : () => unawaited(addRepo()),
                icon: const Icon(Icons.add, size: 18),
              ),
            ],
          ),
        ),
        Expanded(
          child: ListView(
            padding: const EdgeInsets.symmetric(horizontal: 10),
            children: [
              for (final item in repos)
                Padding(
                  padding: const EdgeInsets.only(bottom: 5),
                  child: Material(
                    color: item['id'] == repoId
                        ? const Color(0xffe2eadc)
                        : Colors.transparent,
                    borderRadius: BorderRadius.circular(9),
                    child: InkWell(
                      borderRadius: BorderRadius.circular(9),
                      onTap: blocked
                          ? null
                          : () => unawaited(chooseRepo(item['id'])),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 11,
                          vertical: 12,
                        ),
                        child: Row(
                          children: [
                            Icon(
                              Icons.folder_outlined,
                              size: 19,
                              color: item['id'] == repoId
                                  ? const Color(0xff426b57)
                                  : const Color(0xff83917f),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    item['name'],
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(
                                      fontSize: 13,
                                      fontWeight: FontWeight.w600,
                                    ),
                                  ),
                                  const SizedBox(height: 4),
                                  Text(
                                    item['managed'] == true ? '管理已启用' : '只读浏览',
                                    style: const TextStyle(
                                      fontSize: 10,
                                      color: Color(0xff768570),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
            ],
          ),
        ),
        if (repo != null)
          Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  '当前仓库',
                  style: TextStyle(fontSize: 10, color: Colors.grey.shade600),
                ),
                const SizedBox(height: 7),
                SelectableText(
                  '${repo!['path']}',
                  style: const TextStyle(
                    fontSize: 10,
                    height: 1.5,
                    color: Color(0xff6e7e70),
                  ),
                ),
                const SizedBox(height: 14),
                OutlinedButton.icon(
                  onPressed: blocked ? null : () => unawaited(manageRepo()),
                  icon: Icon(
                    repo!['managed'] == true
                        ? Icons.lock_open
                        : Icons.lock_outline,
                    size: 15,
                  ),
                  label: Text(
                    repo!['managed'] == true ? '切换只读' : '启用管理',
                    style: const TextStyle(fontSize: 11),
                  ),
                ),
                TextButton(
                  onPressed: blocked ? null : () => unawaited(forgetRepo()),
                  child: const Text('从列表取消显示', style: TextStyle(fontSize: 10)),
                ),
              ],
            ),
          ),
        const Padding(
          padding: EdgeInsets.all(20),
          child: Text(
            '本地存储 · 无云服务\nFlutter for macOS',
            style: TextStyle(
              fontSize: 10,
              height: 1.8,
              color: Color(0xff95a08f),
            ),
          ),
        ),
      ],
    ),
  );

  Widget _empty() => Center(
    child: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          padding: const EdgeInsets.all(24),
          decoration: BoxDecoration(
            color: const Color(0xffe8eee0),
            borderRadius: BorderRadius.circular(28),
          ),
          child: const Icon(
            Icons.account_tree_outlined,
            size: 44,
            color: Color(0xff69835a),
          ),
        ),
        const SizedBox(height: 25),
        Text(
          starting
              ? '正在启动本地工作空间'
              : repos.isEmpty
              ? '给你的任务一个清晰的位置'
              : '暂时无法显示仓库',
          style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w600),
        ),
        const SizedBox(height: 10),
        const Text(
          '查看分支、追踪改动，在脑图中整理每一个工作树。',
          style: TextStyle(fontSize: 12, color: Color(0xff7a8974)),
        ),
        const SizedBox(height: 24),
        if (!starting)
          FilledButton.icon(
            onPressed: busy
                ? null
                : () => unawaited(
                    repos.isEmpty ? addRepo() : refresh(withLayout: true),
                  ),
            icon: Icon(repos.isEmpty ? Icons.add : Icons.refresh, size: 18),
            label: Text(repos.isEmpty ? '添加本地仓库' : '重新读取'),
          ),
        if (!starting && !api.isRunning)
          TextButton(
            onPressed: () => unawaited(initialize()),
            child: const Text('重新启动服务'),
          ),
      ],
    ),
  );
}
