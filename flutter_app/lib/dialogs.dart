import 'package:flutter/material.dart';

import 'desk_api.dart';

const _actionLabels = <String, String>{
  'create': '创建工作树',
  'stage': '暂存所选文件',
  'commit': '提交已暂存内容',
  'merge': '快进合并',
  'remove': '移除工作树',
};

Future<void> showActionDialog(
  BuildContext context, {
  required DeskApi api,
  required Map<String, dynamic> snapshot,
  required String action,
  String? worktreeId,
  required Future<void> Function() onChanged,
  String? start,
  List<String>? files,
}) async {
  await showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (context) => _ActionDialog(
      api: api,
      snapshot: snapshot,
      action: action,
      worktreeId: worktreeId,
      onChanged: onChanged,
      start: start,
      files: files,
    ),
  );
}

Future<String?> showTextEntry(
  BuildContext context, {
  required String title,
  String initialValue = '',
  String label = '名称',
}) => showDialog<String>(
  context: context,
  builder: (context) =>
      _TextEntryDialog(title: title, initialValue: initialValue, label: label),
);

class _TextEntryDialog extends StatefulWidget {
  const _TextEntryDialog({
    required this.title,
    required this.initialValue,
    required this.label,
  });

  final String title;
  final String initialValue;
  final String label;

  @override
  State<_TextEntryDialog> createState() => _TextEntryDialogState();
}

class _TextEntryDialogState extends State<_TextEntryDialog> {
  late final TextEditingController _controller = TextEditingController(
    text: widget.initialValue,
  );

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _submit() => Navigator.pop(context, _controller.text.trim());

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: Text(widget.title),
    content: SizedBox(
      width: 420,
      child: TextField(
        controller: _controller,
        autofocus: true,
        decoration: InputDecoration(labelText: widget.label),
        onSubmitted: (_) => _submit(),
      ),
    ),
    actions: [
      TextButton(
        onPressed: () => Navigator.pop(context),
        child: const Text('取消'),
      ),
      FilledButton(onPressed: _submit, child: const Text('保存')),
    ],
  );
}

class _ActionDialog extends StatefulWidget {
  const _ActionDialog({
    required this.api,
    required this.snapshot,
    required this.action,
    required this.worktreeId,
    required this.onChanged,
    required this.start,
    required this.files,
  });

  final DeskApi api;
  final Map<String, dynamic> snapshot;
  final String action;
  final String? worktreeId;
  final Future<void> Function() onChanged;
  final String? start;
  final List<String>? files;

  @override
  State<_ActionDialog> createState() => _ActionDialogState();
}

class _ActionDialogState extends State<_ActionDialog> {
  final _form = GlobalKey<FormState>();
  final _branch = TextEditingController();
  final _path = TextEditingController();
  final _message = TextEditingController();
  final _name = TextEditingController();
  final _email = TextEditingController();
  late final TextEditingController _start;
  late final Set<String> _selectedFiles;
  String? _sourceId;
  String? _targetId;
  Map<String, dynamic>? _preview;
  String? _error;
  String? _completion;
  bool _busy = false;
  bool _acknowledged = false;
  bool _showIdentity = false;

  Map<String, dynamic> get _repo =>
      Map<String, dynamic>.from(widget.snapshot['repo'] as Map? ?? {});

  List<Map<String, dynamic>> get _trees =>
      (widget.snapshot['worktrees'] as List? ?? [])
          .whereType<Map>()
          .map((tree) => Map<String, dynamic>.from(tree))
          .toList();

  Map<String, dynamic>? _treeById(String? id) {
    for (final tree in _trees) {
      if (tree['id'] == id) return tree;
    }
    return null;
  }

  Map<String, dynamic>? get _tree => _treeById(widget.worktreeId);

  List<Map<String, dynamic>> get _workingFiles =>
      (_tree?['files'] as List? ?? [])
          .whereType<Map>()
          .map((file) => Map<String, dynamic>.from(file))
          .where(
            (file) =>
                file['untracked'] == true || (file['working'] ?? ' ') != ' ',
          )
          .toList();

  @override
  void initState() {
    super.initState();
    final branches = widget.snapshot['branches'] as List? ?? [];
    _start = TextEditingController(
      text:
          widget.start ??
          _repo['base']?.toString() ??
          (branches.isEmpty ? 'HEAD' : branches.first.toString()),
    );
    _sourceId =
        widget.worktreeId ??
        (_trees.isEmpty ? null : _trees.first['id']?.toString());
    _selectedFiles = Set<String>.from(widget.files ?? []);
    _selectedFiles.retainAll(
      _workingFiles.map((file) => file['path'].toString()),
    );
  }

  @override
  void dispose() {
    for (final controller in [
      _start,
      _branch,
      _path,
      _message,
      _name,
      _email,
    ]) {
      controller.dispose();
    }
    super.dispose();
  }

  String? get _blockedReason {
    if (!_actionLabels.containsKey(widget.action)) return '不支持此操作。';
    if (_repo['managed'] != true) return '仓库当前为只读，请先启用仓库管理。';
    if (widget.action == 'create' || widget.action == 'merge') return null;
    final tree = _tree;
    if (tree == null) return '工作树已不可用，请关闭此窗口并刷新状态。';
    if (widget.action == 'remove') {
      if (tree['main'] == true) return '主工作树受到保护，无法移除。';
      if (tree['owner'] != 'desk') {
        return '此工作树来自外部或来源未知。请回原管理工具处理；本程序禁止移除和移动。';
      }
    }
    if (tree['missing'] == true) return '工作树目录缺失，无法操作。';
    if (tree['locked'] == true) return '工作树已锁定，无法操作。';
    if (tree['readOnly'] == true) return '此工作树为只读，无法操作。';
    return null;
  }

  bool get _canPreview {
    if (_busy || _blockedReason != null || _completion != null) return false;
    switch (widget.action) {
      case 'stage':
        return _selectedFiles.isNotEmpty;
      case 'commit':
        return (_tree?['staged'] as num? ?? 0) > 0;
      case 'merge':
        return _sourceId != null && _targetId != null && _sourceId != _targetId;
      default:
        return true;
    }
  }

  Map<String, dynamic> _input() => {
    'action': widget.action,
    'repoId': _repo['id'],
    if (widget.worktreeId != null && widget.action != 'merge')
      'worktreeId': widget.worktreeId,
    if (widget.action == 'create') ...{
      'start': _start.text.trim(),
      'branch': _branch.text.trim(),
      'path': _path.text.trim(),
    },
    if (widget.action == 'stage') 'files': _selectedFiles.toList(),
    if (widget.action == 'commit') ...{
      'message': _message.text,
      if (_showIdentity && (_name.text.isNotEmpty || _email.text.isNotEmpty))
        'identity': {'name': _name.text.trim(), 'email': _email.text.trim()},
    },
    if (widget.action == 'merge') ...{
      'sourceId': _sourceId,
      'targetId': _targetId,
    },
  };

  Future<void> _requestPreview() async {
    if (!_canPreview || !(_form.currentState?.validate() ?? true)) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final result = await widget.api.request(
        '/api/preview',
        method: 'POST',
        body: _input(),
      );
      if (!mounted) return;
      setState(() {
        _preview = Map<String, dynamic>.from(result as Map);
        _acknowledged = false;
      });
    } catch (error) {
      if (mounted) setState(() => _error = _errorMessage(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _execute() async {
    if (_busy || !_acknowledged || _preview == null) return;
    final token = _preview!['token'];
    setState(() {
      _busy = true;
      _error = null;
    });
    Map<String, dynamic>? result;
    Object? operationError;
    try {
      result = Map<String, dynamic>.from(
        await widget.api.request(
              '/api/execute',
              method: 'POST',
              body: {'token': token},
            )
            as Map,
      );
      if (result['ok'] != true) {
        operationError =
            '${result['message'] ?? '操作未完成'}'
            '（退出状态 ${result['exitCode'] ?? '未知'}）';
      }
    } catch (error) {
      operationError = error;
    }

    // The backend consumes a preview token on every execution attempt.
    // Never let a failed or uncertain request reuse its confirmation token.
    if (!mounted) return;
    setState(() {
      _preview = null;
      _acknowledged = false;
    });
    Object? refreshError;
    try {
      await widget.onChanged();
    } catch (error) {
      refreshError = error;
    }
    if (!mounted) return;
    setState(() => _busy = false);
    if (operationError != null) {
      setState(() {
        _error =
            '${_errorMessage(operationError!)}\n'
            '本次确认已失效。请核对最新状态后重新预览。'
            '${refreshError == null ? '' : '\n刷新失败：${_errorMessage(refreshError)}'}';
      });
      return;
    }
    final message = result?['message']?.toString() ?? '操作已完成。';
    if (refreshError != null || result?['warning'] == true) {
      setState(() {
        _completion = message;
        _error = refreshError == null
            ? null
            : '操作已完成，但刷新失败：${_errorMessage(refreshError)}。关闭后请刷新状态。';
      });
      return;
    }
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(SnackBar(content: Text(message)));
    Navigator.pop(context);
  }

  static String _errorMessage(Object error) =>
      error.toString().replaceFirst(RegExp(r'^(Exception|StateError):\s*'), '');

  Widget _notice(String text, {bool warning = false, bool error = false}) =>
      Container(
        width: double.infinity,
        margin: const EdgeInsets.only(bottom: 14),
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: error
              ? const Color(0xffffeeee)
              : warning
              ? const Color(0xfffbf3df)
              : const Color(0xffeef3e9),
          borderRadius: BorderRadius.circular(9),
          border: Border.all(
            color: error
                ? const Color(0xffe9b7b2)
                : warning
                ? const Color(0xffe4d5ac)
                : const Color(0xffd6e1cd),
          ),
        ),
        child: SelectableText(
          text,
          style: TextStyle(
            fontSize: 13,
            height: 1.65,
            color: error ? const Color(0xffa5362d) : const Color(0xff4e5f49),
          ),
        ),
      );

  Widget _field(
    TextEditingController controller,
    String label, {
    String? hint,
    int maxLines = 1,
    bool required = true,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 18),
    child: TextFormField(
      controller: controller,
      enabled: !_busy,
      minLines: maxLines,
      maxLines: maxLines == 1 ? 1 : 6,
      decoration: InputDecoration(labelText: label, hintText: hint),
      validator: required
          ? (value) =>
                value == null || value.trim().isEmpty ? '请填写$label' : null
          : null,
    ),
  );

  Widget _intro(String text) => Padding(
    padding: const EdgeInsets.only(bottom: 20),
    child: Text(text, style: const TextStyle(fontSize: 14, height: 1.7)),
  );

  Widget _treeSummary(Map<String, dynamic>? tree) => tree == null
      ? const SizedBox.shrink()
      : _notice('分支：${tree['branch'] ?? 'detached HEAD'}\n目录：${tree['path']}');

  Widget _createForm() => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      _intro('从已提交版本创建一个独立工作目录，用于新任务。'),
      _field(_start, '起始分支或提交', hint: 'main 或提交编号'),
      if ((widget.snapshot['branches'] as List? ?? []).isNotEmpty)
        Padding(
          padding: const EdgeInsets.only(bottom: 16),
          child: Wrap(
            spacing: 6,
            runSpacing: 6,
            children: (widget.snapshot['branches'] as List)
                .take(12)
                .map(
                  (branch) => ActionChip(
                    label: Text(branch.toString()),
                    onPressed: _busy
                        ? null
                        : () => _start.text = branch.toString(),
                  ),
                )
                .toList(),
          ),
        ),
      _field(_branch, '新任务分支名称', hint: 'task/your-task'),
      _field(
        _path,
        '新工作树的完整目录',
        hint: '${_repo['path'] ?? '/Users/…/项目'}-task',
      ),
      _notice('只基于已提交版本创建，不自动携带原目录的未提交内容。目标不能位于现有工作树内，也不能覆盖已有目录。'),
    ],
  );

  Widget _stageForm() {
    final files = _workingFiles;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _intro('选择要暂存的文件。下一步会列出实际范围供你确认。'),
        _treeSummary(_tree),
        Row(
          children: [
            Text('已选 ${_selectedFiles.length} / ${files.length} 个文件'),
            const Spacer(),
            TextButton(
              onPressed: _busy || files.isEmpty
                  ? null
                  : () => setState(() {
                      if (_selectedFiles.length == files.length) {
                        _selectedFiles.clear();
                      } else {
                        _selectedFiles.addAll(
                          files.map((file) => file['path'].toString()),
                        );
                      }
                    }),
              child: Text(
                _selectedFiles.length == files.length && files.isNotEmpty
                    ? '取消全选'
                    : '全选',
              ),
            ),
          ],
        ),
        if (files.isEmpty) _notice('暂无未暂存或未跟踪文件。'),
        for (final file in files)
          CheckboxListTile(
            dense: true,
            contentPadding: EdgeInsets.zero,
            controlAffinity: ListTileControlAffinity.leading,
            value: _selectedFiles.contains(file['path'].toString()),
            onChanged: _busy
                ? null
                : (checked) => setState(() {
                    if (checked == true) {
                      _selectedFiles.add(file['path'].toString());
                    } else {
                      _selectedFiles.remove(file['path'].toString());
                    }
                  }),
            title: Text(
              '${file['originalPath'] == null ? '' : '${file['originalPath']} → '}${file['path']}',
              style: const TextStyle(fontSize: 13),
            ),
            secondary: Text(
              file['untracked'] == true ? '?' : '${file['working']}',
            ),
          ),
        const SizedBox(height: 14),
        _notice('暂存会更新所选文件的暂存版本；其他已有暂存不会被清空。'),
      ],
    );
  }

  Widget _commitForm() => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      _intro('提交包含当前全部已暂存内容。下一步会列出实际范围，请逐项核对。'),
      _treeSummary(_tree),
      _notice('当前有 ${_tree?['staged'] ?? 0} 个已暂存文件。'),
      _field(_message, '提交说明', hint: '简短说明本次改动…', maxLines: 3),
      TextButton.icon(
        onPressed: _busy
            ? null
            : () => setState(() => _showIdentity = !_showIdentity),
        icon: Icon(
          _showIdentity ? Icons.expand_less : Icons.person_outline,
          size: 18,
        ),
        label: Text(_showIdentity ? '收起提交身份' : '需要指定本次提交身份？'),
      ),
      if (_showIdentity) ...[
        const SizedBox(height: 12),
        _field(_name, '姓名', hint: '你的姓名', required: false),
        _field(_email, '邮箱', hint: '你的邮箱', required: false),
        _notice('仅用于这次提交，不修改 Git 配置。留空时使用仓库已有身份。'),
      ],
    ],
  );

  String _treeLabel(Map<String, dynamic> tree) {
    final path = tree['path']?.toString() ?? '';
    final name =
        path.split('/').where((part) => part.isNotEmpty).lastOrNull ?? path;
    return '$name · ${tree['branch'] ?? 'detached HEAD'}';
  }

  Widget _mergeForm() => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      _intro('把来源的已提交版本带到目标分支。目标必须干净，无法快进时会停止。'),
      DropdownButtonFormField<String>(
        initialValue: _sourceId,
        isExpanded: true,
        decoration: const InputDecoration(labelText: '来源工作树'),
        items: _trees
            .map(
              (tree) => DropdownMenuItem(
                value: tree['id'].toString(),
                child: Text(_treeLabel(tree), overflow: TextOverflow.ellipsis),
              ),
            )
            .toList(),
        onChanged: _busy
            ? null
            : (value) => setState(() {
                _sourceId = value;
                if (_targetId == value) _targetId = null;
              }),
      ),
      const Padding(
        padding: EdgeInsets.symmetric(vertical: 14),
        child: Row(
          children: [
            Icon(Icons.south, size: 18),
            SizedBox(width: 8),
            Text('合并到'),
          ],
        ),
      ),
      DropdownButtonFormField<String>(
        key: ValueKey('target-$_sourceId-$_targetId'),
        initialValue: _targetId,
        isExpanded: true,
        hint: const Text('选择目标工作树'),
        decoration: const InputDecoration(labelText: '目标工作树'),
        items: _trees
            .where((tree) => tree['id'] != _sourceId)
            .map(
              (tree) => DropdownMenuItem(
                value: tree['id'].toString(),
                child: Text(_treeLabel(tree), overflow: TextOverflow.ellipsis),
              ),
            )
            .toList(),
        onChanged: _busy ? null : (value) => setState(() => _targetId = value),
      ),
      const SizedBox(height: 18),
      if (_targetId != null) _treeSummary(_treeById(_targetId)),
      _notice('仅允许快进合并，不自动处理冲突。来源未提交的本地内容不会被带入。', warning: true),
    ],
  );

  Widget _removeForm() => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      _intro('删除工作树目录，保留对应分支。仅支持移除由本程序创建且没有本地内容的工作树。'),
      _treeSummary(_tree),
      _notice('“没有未提交修改”不代表没有本地数据。下一步还会检查被忽略的配置、数据库与日志。', warning: true),
    ],
  );

  Widget _previewBody() {
    final preview = _preview!;
    final files = preview['files'] as List?;
    final expiration = DateTime.tryParse(
      preview['expiresAt']?.toString() ?? '',
    )?.toLocal();
    final expiresAt = expiration == null
        ? '稍后'
        : '${expiration.hour.toString().padLeft(2, '0')}:'
              '${expiration.minute.toString().padLeft(2, '0')}:'
              '${expiration.second.toString().padLeft(2, '0')}';
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Chip(label: Text(_actionLabels[widget.action] ?? widget.action)),
            const Spacer(),
            const Text('执行前确认', style: TextStyle(color: Color(0xff6a7a61))),
          ],
        ),
        const SizedBox(height: 14),
        for (final detail in preview['details'] as List? ?? [])
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: SelectableText(
              detail.toString(),
              style: const TextStyle(height: 1.6),
            ),
          ),
        if (files != null) ...[
          const Divider(height: 26),
          Text(
            '${widget.action == 'commit' ? '实际提交范围 · 全部已暂存内容' : '本次涉及文件'}  ${files.length}',
            style: const TextStyle(fontWeight: FontWeight.w600),
          ),
          const SizedBox(height: 10),
          Container(
            width: double.infinity,
            constraints: const BoxConstraints(maxHeight: 230),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: const Color(0xfff6f7f1),
              borderRadius: BorderRadius.circular(8),
            ),
            child: files.isEmpty
                ? const Text('没有文件。')
                : ListView.builder(
                    shrinkWrap: true,
                    itemCount: files.length,
                    itemBuilder: (context, index) => Padding(
                      padding: const EdgeInsets.symmetric(vertical: 4),
                      child: SelectableText(
                        files[index].toString(),
                        style: const TextStyle(
                          fontSize: 13,
                          fontFamily: 'monospace',
                        ),
                      ),
                    ),
                  ),
          ),
          const SizedBox(height: 18),
        ],
        for (final warning in preview['warnings'] as List? ?? [])
          _notice(warning.toString(), warning: true),
        _notice('请先暂停正在修改相关目录的 GPT 任务和其他写入操作。本程序无法可靠检测所有聊天或后台进程。'),
        CheckboxListTile(
          contentPadding: EdgeInsets.zero,
          controlAffinity: ListTileControlAffinity.leading,
          value: _acknowledged,
          onChanged: _busy
              ? null
              : (value) => setState(() => _acknowledged = value ?? false),
          title: const Text(
            '我已核对来源、目标、目录及影响，并已暂停相关写入任务。',
            style: TextStyle(fontSize: 13, height: 1.5),
          ),
        ),
        const SizedBox(height: 8),
        Text(
          '预览有效至 $expiresAt。执行前会重新核对状态；变化后需重新预览。',
          style: const TextStyle(
            fontSize: 12,
            height: 1.5,
            color: Color(0xff738069),
          ),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final label = _actionLabels[widget.action] ?? '工作树操作';
    return PopScope(
      canPop: !_busy,
      child: AlertDialog(
        backgroundColor: const Color(0xfffffefa),
        title: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'WORKTREE DESK',
                    style: TextStyle(
                      fontSize: 10,
                      letterSpacing: 2,
                      color: Color(0xff7d8d71),
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    _completion != null
                        ? '操作已完成'
                        : _preview?['title']?.toString() ?? label,
                  ),
                ],
              ),
            ),
            IconButton(
              tooltip: '关闭',
              onPressed: _busy ? null : () => Navigator.pop(context),
              icon: const Icon(Icons.close, size: 20),
            ),
          ],
        ),
        content: SizedBox(
          width: 580,
          child: ConstrainedBox(
            constraints: BoxConstraints(
              maxHeight: MediaQuery.sizeOf(context).height * .66,
            ),
            child: SingleChildScrollView(
              child: Form(
                key: _form,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (_error != null) _notice(_error!, error: true),
                    if (_completion != null) _notice(_completion!),
                    if (_completion == null && _preview != null) _previewBody(),
                    if (_completion == null && _preview == null) ...[
                      if (_blockedReason != null)
                        _notice(_blockedReason!, warning: true),
                      switch (widget.action) {
                        'create' => _createForm(),
                        'stage' => _stageForm(),
                        'commit' => _commitForm(),
                        'merge' => _mergeForm(),
                        'remove' => _removeForm(),
                        _ => const SizedBox.shrink(),
                      },
                    ],
                  ],
                ),
              ),
            ),
          ),
        ),
        actionsPadding: const EdgeInsets.fromLTRB(24, 8, 24, 22),
        actions: [
          TextButton(
            onPressed: _busy ? null : () => Navigator.pop(context),
            child: Text(_completion == null ? '取消' : '关闭'),
          ),
          if (_preview != null)
            TextButton(
              onPressed: _busy
                  ? null
                  : () => setState(() {
                      _preview = null;
                      _acknowledged = false;
                    }),
              child: const Text('返回修改'),
            ),
          if (_completion == null)
            FilledButton(
              style: widget.action == 'remove'
                  ? FilledButton.styleFrom(
                      backgroundColor: const Color(0xffa84a3a),
                    )
                  : null,
              onPressed: _preview != null
                  ? (_busy || !_acknowledged ? null : _execute)
                  : (_canPreview ? _requestPreview : null),
              child: Text(
                _busy
                    ? (_preview == null ? '正在检查…' : '正在执行…')
                    : _preview != null
                    ? '确认$label'
                    : '预览$label',
              ),
            ),
        ],
      ),
    );
  }
}
