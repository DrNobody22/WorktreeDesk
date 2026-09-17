import 'dart:async';
import 'package:flutter/material.dart';
import 'desk_api.dart';

typedef Json = Map<String, dynamic>;

class Inspector extends StatefulWidget {
  const Inspector(
      {super.key,
      required this.api,
      required this.snapshot,
      required this.worktree,
      this.name,
      required this.busy,
      required this.onClose,
      required this.onAction});
  final DeskApi api;
  final Json snapshot, worktree;
  final String? name;
  final bool busy;
  final VoidCallback onClose;
  final ValueChanged<String> onAction;
  @override
  State<Inspector> createState() => _InspectorState();
}

class _InspectorState extends State<Inspector> {
  bool staged = false, loading = false;
  Json? diff;
  String? file, error;
  int generation = 0;
  @override
  void didUpdateWidget(covariant Inspector old) {
    super.didUpdateWidget(old);
    if (old.worktree['fingerprint'] != widget.worktree['fingerprint']) {
      generation++;
      diff = null;
      file = null;
      error = null;
      loading = false;
    }
  }

  Future<void> loadDiff(String path, {bool allowSensitive = false}) async {
    final request = ++generation;
    setState(() {
      file = path;
      loading = true;
      error = null;
      diff = null;
    });
    try {
      final params = Uri(queryParameters: {
        'worktreeId': widget.worktree['id'],
        'path': path,
        'staged': '$staged',
        'allowSensitive': '$allowSensitive'
      }).query;
      final result = await widget.api
          .request('/api/repos/${widget.snapshot['repo']['id']}/diff?$params');
      if (mounted && request == generation)
        setState(() => diff = Map<String, dynamic>.from(result));
    } catch (e) {
      if (mounted && request == generation) setState(() => error = '$e');
    } finally {
      if (mounted && request == generation) setState(() => loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final w = widget.worktree;
    final canWrite = widget.snapshot['repo']['managed'] == true &&
        w['readOnly'] != true &&
        w['locked'] != true &&
        w['missing'] != true &&
        w['error'] == null &&
        !widget.busy;
    final files = (w['files'] as List)
        .cast<Json>()
        .where((f) => staged
            ? f['index'] != ' ' && f['index'] != '?'
            : f['working'] != ' ' || f['untracked'] == true)
        .toList();
    return Container(
        color: const Color(0xfffbfcf8),
        child: Column(children: [
          Padding(
              padding: const EdgeInsets.fromLTRB(20, 16, 10, 14),
              child: Row(children: [
                const Icon(Icons.account_tree_outlined,
                    size: 18, color: Color(0xff69835a)),
                const SizedBox(width: 9),
                const Expanded(
                    child: Text('工作树详情',
                        style: TextStyle(
                            fontSize: 12, fontWeight: FontWeight.w600))),
                IconButton(
                    tooltip: '关闭详情',
                    onPressed: widget.onClose,
                    icon: const Icon(Icons.close, size: 17))
              ])),
          Expanded(
              child: ListView(
                  padding: const EdgeInsets.symmetric(horizontal: 20),
                  children: [
                Row(children: [
                  Expanded(
                      child: Text(widget.name ?? w['branch'] ?? '分离 HEAD',
                          style: const TextStyle(
                              fontSize: 20, fontWeight: FontWeight.w600))),
                  IconButton(
                      tooltip: '修改显示名称',
                      onPressed:
                          widget.busy ? null : () => widget.onAction('rename'),
                      icon: const Icon(Icons.edit_outlined, size: 16))
                ]),
                const SizedBox(height: 7),
                SelectableText('${w['path']}',
                    style: const TextStyle(
                        fontSize: 11, height: 1.6, color: Color(0xff74806f))),
                const SizedBox(height: 12),
                Wrap(spacing: 6, runSpacing: 6, children: [
                  _badge(w['main'] == true
                      ? '主工作树'
                      : w['owner'] == 'desk'
                          ? '由本工具创建'
                          : '外部 / 未知来源'),
                  if (w['readOnly'] == true) _badge('只读'),
                  if (w['locked'] == true) _badge('已锁定'),
                  if (w['missing'] == true) _badge('目录缺失')
                ]),
                const SizedBox(height: 16),
                Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                        color: const Color(0xfff0f3eb),
                        borderRadius: BorderRadius.circular(9)),
                    child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                              '相对 ${widget.snapshot['repo']['base'] ?? '未选择基准'}',
                              style: const TextStyle(
                                  fontSize: 10, color: Color(0xff7a8873))),
                          const SizedBox(height: 6),
                          Text(
                              w['ahead'] == null
                                  ? '提交关系不可用'
                                  : '领先 ${w['ahead']} · 落后 ${w['behind']}',
                              style: const TextStyle(
                                  fontSize: 12, fontWeight: FontWeight.w500))
                        ])),
                if (w['error'] != null) _notice('${w['error']}'),
                const SizedBox(height: 20),
                Row(children: [
                  const Text('文件改动',
                      style:
                          TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                  const Spacer(),
                  Text('${(w['files'] as List).length} 个文件',
                      style: const TextStyle(
                          fontSize: 11, color: Color(0xff7a8873)))
                ]),
                const SizedBox(height: 12),
                SizedBox(
                    width: double.infinity,
                    child: SegmentedButton<bool>(
                        showSelectedIcon: false,
                        style: const ButtonStyle(
                            visualDensity: VisualDensity.compact,
                            textStyle: WidgetStatePropertyAll(
                                TextStyle(fontSize: 10))),
                        segments: [
                          const ButtonSegment(
                              value: false, label: Text('未暂存 / 未跟踪')),
                          ButtonSegment(
                              value: true, label: Text('已暂存 ${w['staged']}'))
                        ],
                        selected: {staged},
                        onSelectionChanged: (values) => setState(() {
                              staged = values.first;
                              file = null;
                              diff = null;
                              error = null;
                              loading = false;
                              generation++;
                            }))),
                const SizedBox(height: 8),
                if (files.isEmpty)
                  Padding(
                      padding: const EdgeInsets.symmetric(vertical: 25),
                      child: Column(children: [
                        const Icon(Icons.check_circle_outline,
                            color: Color(0xff83967b)),
                        const SizedBox(height: 8),
                        Text(staged ? '暂无已暂存内容' : '暂无未暂存或未跟踪文件',
                            style: const TextStyle(
                                fontSize: 11, color: Color(0xff7a8873)))
                      ])),
                for (final f in files)
                  Material(
                      color: file == f['path']
                          ? const Color(0xffeaf0e4)
                          : Colors.transparent,
                      borderRadius: BorderRadius.circular(6),
                      child: InkWell(
                          onTap: () => unawaited(loadDiff(f['path'])),
                          child: Padding(
                              padding: const EdgeInsets.symmetric(
                                  horizontal: 8, vertical: 9),
                              child: Row(children: [
                                Text(
                                    f['untracked'] == true
                                        ? '?'
                                        : '${staged ? f['index'] : f['working']}',
                                    style: const TextStyle(
                                        fontSize: 11,
                                        fontWeight: FontWeight.w600,
                                        color: Color(0xff6b8b50))),
                                const SizedBox(width: 9),
                                Expanded(
                                    child: Text(
                                        '${f['originalPath'] != null ? '${f['originalPath']} → ' : ''}${f['path']}',
                                        overflow: TextOverflow.ellipsis,
                                        style: const TextStyle(fontSize: 11))),
                                const Icon(Icons.chevron_right,
                                    size: 14, color: Color(0xff95a18c))
                              ])))),
                if (file != null) ...[
                  const SizedBox(height: 14),
                  Text(file!,
                      style: const TextStyle(
                          fontSize: 11, fontWeight: FontWeight.w600)),
                  const SizedBox(height: 5),
                  Text(staged ? '已暂存差异 · 将进入提交' : '工作目录差异 · 尚未暂存',
                      style: const TextStyle(
                          fontSize: 10, color: Color(0xff7a8873))),
                  const SizedBox(height: 8),
                  if (loading) const LinearProgressIndicator(minHeight: 2),
                  if (error != null) _notice(error!),
                  if (diff?['warning'] != null) _notice('${diff!['warning']}'),
                  if (diff?['warning'] != null &&
                      (diff!['text'] ?? '').isEmpty &&
                      diff!['binary'] != true &&
                      diff!['truncated'] != true &&
                      RegExp('敏感|凭据|默认隐藏|sensitive|secret',
                              caseSensitive: false)
                          .hasMatch('${diff!['warning']}'))
                    TextButton(
                        onPressed: () =>
                            unawaited(loadDiff(file!, allowSensitive: true)),
                        child: const Text('我确认在本机显示此敏感文件',
                            style: TextStyle(fontSize: 10))),
                  if (diff?['binary'] == true) _notice('二进制文件不显示文本差异。'),
                  if (diff?['truncated'] == true)
                    _notice('文件过大，请在本地编辑器查看完整内容。'),
                  if ((diff?['text'] ?? '').isNotEmpty)
                    Container(
                        constraints: const BoxConstraints(maxHeight: 300),
                        decoration: BoxDecoration(
                            color: const Color(0xfff2f4ef),
                            borderRadius: BorderRadius.circular(7)),
                        child: SingleChildScrollView(
                            child: SingleChildScrollView(
                                scrollDirection: Axis.horizontal,
                                child: Padding(
                                    padding: const EdgeInsets.all(10),
                                    child: SelectionArea(
                                        child: Column(
                                            crossAxisAlignment:
                                                CrossAxisAlignment.start,
                                            children: [
                                          for (final line
                                              in (diff!['text'] as String)
                                                  .split('\n'))
                                            Text(line.isEmpty ? ' ' : line,
                                                style: TextStyle(
                                                    fontFamily: 'Menlo',
                                                    fontSize: 10,
                                                    height: 1.6,
                                                    color: line.startsWith('+')
                                                        ? const Color(
                                                            0xff267744)
                                                        : line.startsWith('-')
                                                            ? const Color(
                                                                0xffb54940)
                                                            : line.startsWith(
                                                                    '@@')
                                                                ? const Color(
                                                                    0xff5177a8)
                                                                : const Color(
                                                                    0xff596457)))
                                        ]))))))
                ],
                const SizedBox(height: 18),
                Wrap(spacing: 7, runSpacing: 7, children: [
                  OutlinedButton.icon(
                      onPressed:
                          canWrite ? () => widget.onAction('stage') : null,
                      icon: const Icon(Icons.add_box_outlined, size: 15),
                      label:
                          const Text('选择并暂存', style: TextStyle(fontSize: 11))),
                  FilledButton.icon(
                      onPressed: canWrite && (w['staged'] as num) > 0
                          ? () => widget.onAction('commit')
                          : null,
                      icon: const Icon(Icons.check, size: 15),
                      label: const Text('提交改动', style: TextStyle(fontSize: 11)))
                ]),
                const SizedBox(height: 20),
                const Divider(),
                const SizedBox(height: 12),
                const Text('工作树操作',
                    style:
                        TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                const SizedBox(height: 9),
                _operation(Icons.folder_open, '在 Finder 中打开',
                    widget.busy ? null : () => widget.onAction('open')),
                _operation(
                    Icons.fork_right,
                    '从此版本新建工作树',
                    widget.snapshot['repo']['managed'] == true && !widget.busy
                        ? () => widget.onAction('create')
                        : null),
                _operation(Icons.merge, '快进合并',
                    canWrite ? () => widget.onAction('merge') : null),
                _operation(
                    Icons.delete_outline,
                    '安全移除工作树',
                    canWrite && w['main'] != true && w['owner'] == 'desk'
                        ? () => widget.onAction('remove')
                        : null),
                if (!canWrite)
                  const Padding(
                      padding: EdgeInsets.only(top: 8),
                      child: Text('只读仓库、外部工作树或已锁定目录的写操作受到保护。',
                          style: TextStyle(
                              fontSize: 10,
                              height: 1.6,
                              color: Color(0xff8a9383)))),
                const SizedBox(height: 25),
              ])),
        ]));
  }

  Widget _badge(String label) => Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
          color: const Color(0xffedf1e7),
          borderRadius: BorderRadius.circular(4)),
      child: Text(label,
          style: const TextStyle(fontSize: 10, color: Color(0xff6e8060))));
  Widget _notice(String text) => Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Container(
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(
              color: const Color(0xfffff1df),
              borderRadius: BorderRadius.circular(6)),
          child: Text(text,
              style: const TextStyle(
                  fontSize: 11, height: 1.5, color: Color(0xff9a703d)))));
  Widget _operation(IconData icon, String text, VoidCallback? fn) => Align(
      alignment: Alignment.centerLeft,
      child: TextButton.icon(
          onPressed: fn,
          icon: Icon(icon, size: 16),
          label: Text(text, style: const TextStyle(fontSize: 11))));
}
