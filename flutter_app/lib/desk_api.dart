import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';

class DeskApiException implements Exception {
  const DeskApiException(this.message, {this.statusCode});
  final String message;
  final int? statusCode;
  @override
  String toString() => message;
}

/// Owns one private loopback backend for this desktop application instance.
/// Mutating requests are never automatically retried.
class DeskApi {
  DeskApi({this.gitExecutable});

  final String? gitExecutable;
  static const native = MethodChannel('worktree_desk/native');

  final HttpClient _http = HttpClient()
    ..connectionTimeout = const Duration(seconds: 10);
  Process? _process;
  Uri? _baseUri;
  String? _token;
  String? _instanceId;
  Future<void>? _starting;
  int? _exitCode;
  bool _shutDown = false;
  final StringBuffer _stderr = StringBuffer();
  String? warning;

  Uri get baseUri => _baseUri ?? (throw const DeskApiException('本地服务尚未启动'));
  bool get isRunning => _token != null && _exitCode == null && !_shutDown;

  Future<void> start() {
    if (_shutDown)
      return Future.error(const DeskApiException('本地服务已退出，请重新打开应用。'));
    // Only an explicit restart creates a fresh session after the child exits.
    // Ordinary requests below never restart or replay themselves.
    if (_exitCode != null) _starting = null;
    if (_starting != null) return _starting!;
    final attempt = _start();
    _starting = attempt;
    // A failed attempt can be explicitly retried. _start waits for the owned
    // child to finish first, so a retry cannot start two backends.
    unawaited(
      attempt.then<void>(
        (_) {},
        onError: (Object error, StackTrace stack) {
          if (identical(_starting, attempt)) _starting = null;
        },
      ),
    );
    return attempt;
  }

  Future<void> _start() async {
    final previous = _process;
    if (previous != null && _exitCode == null) {
      await _disconnectParent();
      try {
        await previous.exitCode.timeout(const Duration(seconds: 15));
      } on TimeoutException {
        throw const DeskApiException('上一次启动仍在安全退出，请稍后重试。');
      }
    }
    _process = null;
    _exitCode = null;
    _baseUri = null;
    _token = null;
    _instanceId = null;
    _stderr.clear();
    warning = null;
    Map<Object?, Object?> paths = const {};
    final configuredRoot = Platform.environment['WORKTREE_DESK_RESOURCE_ROOT'];
    if (configuredRoot == null) {
      paths = await native.invokeMapMethod<Object?, Object?>('getPaths') ?? {};
    }
    final root = configuredRoot ?? paths['resourceRoot'] as String?;
    final dataDir =
        Platform.environment['WORKTREE_DESK_DATA_DIR'] ??
        paths['dataDir'] as String? ??
        '${Platform.environment['HOME']}/Library/Application Support/Worktree Desk Flutter';
    if (root == null || root.isEmpty) {
      throw const DeskApiException('找不到应用资源目录，请重新构建 macOS 应用。');
    }
    final node = '$root/runtime/node';
    final entry = '$root/scripts/flutter-backend.mjs';
    if (!await File(node).exists() || !await File(entry).exists()) {
      throw const DeskApiException(
        '应用内的本地运行环境不完整，请使用完整打包的 Worktree Desk Flutter.app。',
      );
    }

    final ready = Completer<Map<String, dynamic>>();
    try {
      final child = await Process.start(
        node,
        [entry],
        workingDirectory: root,
        environment: {
          'WORKTREE_DESK_RESOURCE_ROOT': root,
          'WORKTREE_DESK_DATA_DIR': dataDir,
          if (gitExecutable != null)
            'WORKTREE_DESK_GIT_EXECUTABLE': gitExecutable!,
        },
      );
      _process = child;
      child.stderr.transform(utf8.decoder).listen((text) {
        // Keep diagnostics bounded; no token is logged or persisted.
        if (_stderr.length < 16000) _stderr.write(text);
      });
      child.stdout
          .transform(utf8.decoder)
          .transform(const LineSplitter())
          .listen(
            (line) {
              if (ready.isCompleted) return;
              try {
                final value = jsonDecode(line);
                if (value is Map<String, dynamic> &&
                    value['port'] is int &&
                    value['port'] > 0 &&
                    value['port'] <= 65535 &&
                    value['instanceId'] is String &&
                    RegExp(
                      r'^[a-zA-Z0-9-]{20,100}$',
                    ).hasMatch(value['instanceId'])) {
                  ready.complete(value);
                } else {
                  ready.completeError(const DeskApiException('本地服务的启动信息无效'));
                }
              } catch (error) {
                ready.completeError(DeskApiException('无法读取本地服务的启动信息：$error'));
              }
            },
            onError: (Object error) {
              if (!ready.isCompleted) ready.completeError(error);
            },
          );
      unawaited(
        child.exitCode.then((code) {
          if (_process != child) return;
          _exitCode = code;
          if (!ready.isCompleted) {
            ready.completeError(DeskApiException(_startupError(code)));
          } else if (!_shutDown) {
            warning = '本地服务已停止（$code）。请重新打开应用；操作不会自动重试。';
          }
        }),
      );
      final message = await ready.future.timeout(const Duration(seconds: 35));
      _baseUri = Uri.parse('http://127.0.0.1:${message['port']}');
      _instanceId = message['instanceId'] as String;
      final health = await _send(
        '/health',
        timeout: const Duration(seconds: 10),
      );
      if (health is! Map ||
          health['app'] != 'worktree-desk' ||
          health['instanceId'] != _instanceId) {
        throw const DeskApiException('本地服务身份校验失败');
      }
      final session = await _send(
        '/api/session',
        timeout: const Duration(seconds: 10),
      );
      if (session is! Map ||
          session['token'] is! String ||
          !RegExp(r'^[0-9a-f]{64}$').hasMatch(session['token'])) {
        throw const DeskApiException('本地会话初始化失败');
      }
      _token = session['token'] as String;
    } on TimeoutException {
      await _disconnectParent();
      throw DeskApiException('本地服务启动超时。${_stderr.toString().trim()}');
    } catch (_) {
      await _disconnectParent();
      rethrow;
    }
  }

  String _startupError(int code) {
    final detail = _stderr.toString().trim();
    return detail.isEmpty ? '本地服务启动失败（$code）' : detail;
  }

  Future<dynamic> request(
    String path, {
    String method = 'GET',
    Object? body,
  }) async {
    if (_shutDown || _exitCode != null) {
      throw const DeskApiException('本地服务已停止，请重新启动服务。');
    }
    await start();
    if (_shutDown || _exitCode != null) {
      throw const DeskApiException('本地服务已停止，请重新打开应用。');
    }
    return _send(path, method: method, body: body);
  }

  Future<dynamic> _send(
    String path, {
    String method = 'GET',
    Object? body,
    Duration? timeout,
  }) async {
    if (!path.startsWith('/') || path.startsWith('//')) {
      throw const DeskApiException('本地接口路径无效');
    }
    final uri = baseUri.resolve(path);
    if (uri.origin != baseUri.origin) throw const DeskApiException('本地接口来源无效');
    final verb = method.toUpperCase();
    HttpClientRequest? outgoing;
    try {
      return await (() async {
        final request = await _http.openUrl(verb, uri);
        outgoing = request;
        request.followRedirects = false;
        request.headers.set(HttpHeaders.acceptHeader, 'application/json');
        if (_token != null) request.headers.set('X-Desk-Token', _token!);
        if (verb != 'GET') {
          request.headers.set('Origin', baseUri.origin);
          request.headers.contentType = ContentType.json;
          request.write(jsonEncode(body ?? {}));
        }
        final response = await request.close();
        final bytes = <int>[];
        await for (final part in response) {
          if (bytes.length + part.length > 8 * 1024 * 1024) {
            throw const DeskApiException('本地服务返回的内容过大');
          }
          bytes.addAll(part);
        }
        final decoded = bytes.isEmpty ? null : jsonDecode(utf8.decode(bytes));
        if (response.statusCode < 200 || response.statusCode >= 300) {
          final message = decoded is Map ? decoded['error'] : null;
          throw DeskApiException(
            message is String ? message : '本地请求失败（${response.statusCode}）',
            statusCode: response.statusCode,
          );
        }
        return decoded;
      })().timeout(timeout ?? Duration(seconds: verb == 'GET' ? 60 : 180));
    } on TimeoutException {
      outgoing?.abort();
      throw DeskApiException(
        verb == 'GET' ? '读取超时，请稍后刷新。' : '操作等待超时。请刷新检查实际结果后再决定下一步；此次操作未自动重试。',
      );
    } on SocketException {
      throw DeskApiException(
        verb == 'GET' ? '无法连接本地服务，请重新打开应用。' : '本地连接已中断，请检查实际结果；此次操作未自动重试。',
      );
    } on HttpException {
      throw const DeskApiException('本地服务连接中断，请刷新检查实际结果；请求未自动重试。');
    } on FormatException {
      throw const DeskApiException('本地服务返回格式无效，请刷新检查实际结果。');
    }
  }

  /// Busy responses propagate to the UI. A Git operation is never force-killed.
  Future<void> shutdown() async {
    if (_shutDown) return;
    if (_token == null && _starting != null) {
      try {
        await _starting;
      } catch (_) {
        /* Still close any owned startup process below. */
      }
    }
    if (_process == null || _exitCode != null) {
      _shutDown = true;
      _http.close();
      return;
    }
    if (_baseUri == null || _token == null) {
      await _disconnectParent();
    } else {
      await _send(
        '/api/quit',
        method: 'POST',
        body: {'instanceId': _instanceId},
        timeout: const Duration(seconds: 15),
      );
    }
    try {
      await _process!.exitCode.timeout(const Duration(seconds: 15));
    } on TimeoutException {
      throw const DeskApiException('本地服务仍在安全退出，请等待当前操作完成后再退出。');
    }
    _shutDown = true;
    warning = null;
    await _disconnectParent();
    _http.close();
  }

  Future<void> _disconnectParent() async {
    try {
      await _process?.stdin.close();
    } catch (_) {
      /* The backend already exited. */
    }
  }
}
