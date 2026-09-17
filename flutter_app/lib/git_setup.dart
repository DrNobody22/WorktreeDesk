import 'dart:async';

import 'package:flutter/material.dart';

import 'desk_api.dart';

class GitStatus {
  const GitStatus({
    required this.available,
    this.path,
    this.version,
    this.message = '',
  });

  final bool available;
  final String? path;
  final String? version;
  final String message;
}

class GitInstallResult {
  const GitInstallResult({required this.requested, required this.message});
  final bool requested;
  final String message;
}

/// The native bridge only probes real Git binaries. Installation is a separate,
/// explicit action that asks macOS to show Apple's installer.
class GitSetup {
  const GitSetup();

  Future<GitStatus> check() async {
    final result = await DeskApi.native
        .invokeMapMethod<String, dynamic>('checkGit')
        .timeout(const Duration(seconds: 35));
    final path = result?['path'] as String?;
    if (result == null ||
        result['available'] is! bool ||
        (result['available'] == true &&
            (path == null ||
                !path.startsWith('/') ||
                RegExp(r'[\x00-\x1f\x7f]').hasMatch(path)))) {
      throw const DeskApiException('Git 检测结果不完整，请重新检测。');
    }
    return GitStatus(
      available: result['available'] == true,
      path: path,
      version: result['version'] as String?,
      message: result['message'] as String? ?? '',
    );
  }

  Future<GitInstallResult> install() async {
    final result = await DeskApi.native
        .invokeMapMethod<String, dynamic>('installGit')
        .timeout(const Duration(seconds: 35));
    return GitInstallResult(
      requested: result?['requested'] == true,
      message: result?['message'] as String? ?? '未能打开安装窗口，请稍后重试。',
    );
  }
}

/// No repository service starts before Git is usable. This gate also owns the
/// native quit callback until the desk takes over, so setup never traps users.
class GitSetupGate extends StatefulWidget {
  const GitSetupGate({
    super.key,
    this.setup = const GitSetup(),
    required this.builder,
  });

  final GitSetup setup;
  final Widget Function(String gitExecutable) builder;

  @override
  State<GitSetupGate> createState() => _GitSetupGateState();
}

class _GitSetupGateState extends State<GitSetupGate>
    with WidgetsBindingObserver {
  GitStatus? _status;
  bool _checking = false;
  bool _requesting = false;
  bool _waiting = false;
  bool _handedOff = false;
  bool _deskCreated = false;
  bool _closing = false;
  String? _problem;
  String? _notice;
  Timer? _poll;
  Timer? _waitLimit;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    DeskApi.native.setMethodCallHandler((call) async {
      if (call.method == 'quitRequested') {
        setState(() => _closing = true);
        _cancelPolling();
        return true;
      }
      if (call.method == 'refreshRequested') await _check();
      return null;
    });
    unawaited(_check());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) unawaited(_check());
  }

  void _cancelPolling() {
    _poll?.cancel();
    _waitLimit?.cancel();
    _poll = null;
    _waitLimit = null;
  }

  @override
  void dispose() {
    _cancelPolling();
    WidgetsBinding.instance.removeObserver(this);
    if (!_deskCreated) DeskApi.native.setMethodCallHandler(null);
    super.dispose();
  }

  Future<void> _check({bool clearProblem = true}) async {
    if (_checking || _requesting || _handedOff || _closing) return;
    setState(() {
      _checking = true;
      if (clearProblem) _problem = null;
    });
    try {
      final status = await widget.setup.check();
      if (!mounted || _closing) return;
      // Check injected implementations too: only a usable absolute executable
      // may cross the boundary into the repository service.
      if (status.available &&
          (status.path == null ||
              !status.path!.startsWith('/') ||
              RegExp(r'[\x00-\x1f\x7f]').hasMatch(status.path!))) {
        throw const DeskApiException('Git 检测结果不完整，请重新检测。');
      }
      if (status.available) {
        _cancelPolling();
        _handedOff = true;
        WidgetsBinding.instance.removeObserver(this);
      }
      setState(() => _status = status);
    } catch (error) {
      if (mounted && !_closing) {
        setState(
          () => _problem = error is TimeoutException
              ? '检测耗时较长，请稍后重新检测。'
              : '无法完成 Git 检测：$error',
        );
      }
    } finally {
      if (mounted && !_closing) setState(() => _checking = false);
    }
  }

  Future<void> _install() async {
    if (_requesting || _checking || _handedOff || _closing) return;
    _cancelPolling();
    setState(() {
      _requesting = true;
      _waiting = false;
      _problem = null;
      _notice = null;
    });
    try {
      final result = await widget.setup.install();
      if (!mounted || _closing) return;
      setState(() {
        _waiting = result.requested;
        if (result.requested) {
          _notice = '请在系统安装窗口中确认并完成安装。安装好后会自动进入工作空间。';
        } else {
          _problem = result.message;
        }
      });
      if (result.requested) {
        _poll = Timer.periodic(const Duration(seconds: 5), (_) {
          unawaited(_check());
        });
        _waitLimit = Timer(const Duration(minutes: 30), () {
          if (!mounted || _handedOff || _closing) return;
          _cancelPolling();
          setState(() {
            _waiting = false;
            _notice = '还未检测到安装完成。如果系统仍在下载，请继续等待，完成后点击“重新检测”。';
          });
        });
      }
    } catch (error) {
      if (mounted && !_closing) {
        setState(
          () => _problem = '未能确认安装窗口是否打开。若已出现系统窗口，请完成安装后点击“重新检测”。\n$error',
        );
      }
    } finally {
      if (mounted && !_closing) setState(() => _requesting = false);
    }
    // Tools may already be installed, or finish before the system dialog closes.
    if (mounted && !_closing) await _check(clearProblem: false);
  }

  @override
  Widget build(BuildContext context) {
    if (_closing) return const Scaffold(body: Center(child: Text('正在退出…')));
    if (_handedOff) {
      _deskCreated = true;
      return widget.builder(_status!.path!);
    }
    final busy = _checking || _requesting;
    final initialCheck = _status == null && _problem == null;
    return Scaffold(
      body: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(32),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 570),
            child: Card(
              elevation: 0,
              child: Padding(
                padding: const EdgeInsets.all(36),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Icon(
                      Icons.account_tree_outlined,
                      color: Color(0xff426b57),
                      size: 38,
                    ),
                    const SizedBox(height: 16),
                    const Text(
                      'Worktree Desk',
                      style: TextStyle(fontSize: 16, color: Color(0xff426b57)),
                    ),
                    const SizedBox(height: 10),
                    Text(
                      initialCheck
                          ? '正在检查 Git'
                          : _waiting
                          ? '等待 Git 安装完成'
                          : '准备好 Git，就可以开始',
                      style: const TextStyle(
                        fontSize: 25,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    const SizedBox(height: 18),
                    Text(
                      initialCheck
                          ? '正在确认这台 Mac 是否具备管理本地仓库所需的工具。'
                          : 'Worktree Desk 使用 Git 读取和管理本地仓库。',
                      style: const TextStyle(fontSize: 14, height: 1.6),
                    ),
                    if (!initialCheck &&
                        _status?.message.isNotEmpty == true) ...[
                      const SizedBox(height: 10),
                      Text(
                        _status!.message,
                        style: const TextStyle(height: 1.5),
                      ),
                    ],
                    if (_notice != null) ...[
                      const SizedBox(height: 14),
                      Text(_notice!, style: const TextStyle(height: 1.6)),
                    ],
                    if (_problem != null) ...[
                      const SizedBox(height: 14),
                      Text(
                        _problem!,
                        style: TextStyle(
                          color: Theme.of(context).colorScheme.error,
                          height: 1.6,
                        ),
                      ),
                    ],
                    const SizedBox(height: 24),
                    if (busy) ...[
                      const LinearProgressIndicator(),
                      const SizedBox(height: 14),
                      Text(_requesting ? '正在打开系统安装窗口…' : '正在检测…'),
                      const SizedBox(height: 18),
                    ],
                    if (!initialCheck) ...[
                      Wrap(
                        spacing: 12,
                        runSpacing: 12,
                        children: [
                          FilledButton.icon(
                            onPressed: busy
                                ? null
                                : () => unawaited(_install()),
                            icon: const Icon(Icons.download_outlined, size: 18),
                            label: Text(_waiting ? '重新打开安装窗口' : '安装 Git'),
                          ),
                          OutlinedButton.icon(
                            onPressed: busy ? null : () => unawaited(_check()),
                            icon: const Icon(Icons.refresh, size: 18),
                            label: const Text('重新检测'),
                          ),
                        ],
                      ),
                      const SizedBox(height: 18),
                      const Text(
                        '安装会打开 Apple 官方命令行工具安装窗口，需要联网并由你确认。安装完成后自动继续；无需安装 Flutter 或 Node。',
                        style: TextStyle(
                          fontSize: 12,
                          height: 1.7,
                          color: Color(0xff6e7e70),
                        ),
                      ),
                      if (_waiting)
                        TextButton(
                          onPressed: () {
                            _cancelPolling();
                            setState(() {
                              _waiting = false;
                              _notice = '已停止自动检测。系统安装不受影响，完成后可点击“重新检测”。';
                            });
                          },
                          child: const Text('停止自动检测'),
                        ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
