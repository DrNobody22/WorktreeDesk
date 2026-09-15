import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlow, Background, BackgroundVariant, Handle, Position, ViewportPortal, applyNodeChanges, type Edge, type NodeChange, type Node, type NodeProps, type ReactFlowInstance, type Viewport } from '@xyflow/react';
import type { Repo, Snapshot, Worktree, Layout, ActionInput, Preview, DiffResult, FileChange } from '../shared';
import { DEFAULT_APPEARANCE, type Appearance } from '../appearance';
import { AppearancePanel } from './AppearancePanel';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import { snapNodePosition, type AlignmentNode, type AlignmentResult } from './alignment';
import '@xyflow/react/dist/style.css';
import './styles.css';

let sessionToken = '';
async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  if (!sessionToken) {
    const response = await fetch('/api/session', { credentials: 'same-origin' });
    if (!response.ok) throw new Error('无法连接本地服务，请重新打开 Worktree Desk。');
    sessionToken = (await response.json()).token;
  }
  const response = await fetch(path, {
    method, credentials: 'same-origin', headers: { 'X-Desk-Token': sessionToken, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `本地服务请求失败（${response.status}）`);
  return result as T;
}

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, React.ReactNode> = {
    branch: <><path d="M6 3v12a4 4 0 0 0 4 4h2M6 9h6a6 6 0 0 0 6-6"/><circle cx="6" cy="3" r="2"/><circle cx="18" cy="3" r="2"/><circle cx="14" cy="19" r="2"/></>,
    plus: <path d="M12 5v14M5 12h14"/>,
    refresh: <><path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.1 8a7.5 7.5 0 0 1 12.4-3L20 8M4 16l2.5 3A7.5 7.5 0 0 0 19 16"/></>,
    fit: <path d="M9 3H3v6M15 3h6v6M3 15v6h6M21 15v6h-6"/>,
    arrange: <><rect x="9" y="9" width="6" height="6" rx="1"/><rect x="2" y="2" width="4" height="4" rx="1"/><rect x="18" y="2" width="4" height="4" rx="1"/><rect x="2" y="18" width="4" height="4" rx="1"/><rect x="18" y="18" width="4" height="4" rx="1"/><path d="m6 6 3 3m6 0 3-3M6 18l3-3m6 0 3 3"/></>,
    folder: <path d="M3 5h6l2 3h10v12H3z"/>,
    copy: <><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V3H3v13h5"/></>,
    close: <path d="m6 6 12 12M6 18 18 6"/>,
    check: <path d="m5 12 4 4L19 6"/>,
    arrow: <path d="M4 12h16m-6-6 6 6-6 6"/>,
    lock: <><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4M12 14v3"/></>,
    dots: <><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>,
    log: <><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 7h6M9 12h6M9 17h4"/></>,
    power: <><path d="M12 2v10M6 5a9 9 0 1 0 12 0"/></>,
    file: <><path d="M5 2h9l5 5v15H5zM14 2v6h5M8 13h8M8 17h6"/></>,
    minus: <path d="M5 12h14"/>,
    download: <><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></>,
    palette: <><path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1-3.7 1.5 1.5 0 0 1 .8-2.8H17a4 4 0 0 0 4-4A8 8 0 0 0 12 3Z"/><circle cx="7.5" cy="9" r=".8"/><circle cx="12" cy="6.5" r=".8"/><circle cx="16.5" cy="9" r=".8"/><circle cx="7" cy="14" r=".8"/></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] || paths.branch}</svg>;
}
const shortHead = (head: string) => head?.slice(0, 8) || '无提交';
const baseName = (path: string) => path.split('/').filter(Boolean).at(-1) || path;
const hasStaged = (f: FileChange) => !f.untracked && f.index !== ' ' && f.index !== '?' && f.index !== '.';
const hasWorking = (f: FileChange) => f.untracked || (f.working !== ' ' && f.working !== '?' && f.working !== '.');
const actionLabels = { create: '创建工作树', stage: '暂存所选文件', commit: '提交已暂存内容', merge: '快进合并', remove: '移除工作树' };
const autoPositions = (worktrees: Worktree[]): Layout['positions'] => {
  const positions: Layout['positions'] = { repository: { x: 20, y: 30 } };
  const half = Math.ceil(worktrees.length / 2);
  worktrees.forEach((w, i) => {
    const left = i < half;
    const row = left ? i : i - half;
    const rows = left ? half : worktrees.length - half;
    positions[w.id] = { x: left ? -390 : 390, y: (row - (rows - 1) / 2) * 285 - 55 };
  });
  return positions;
};

type TreeNodeData = { worktree: Worktree; name: string; selected: boolean; base: string | null };
function NodeHandles({ type }: { type: 'source' | 'target' }) {
  return <>{[Position.Left, Position.Right, Position.Top, Position.Bottom].map(position => <Handle key={position} id={position} type={type} position={position}/>)}</>;
}
function WorktreeNode({ data }: NodeProps<Node<TreeNodeData>>) {
  const w = data.worktree;
  return <div className={`tree-node ${data.selected ? 'is-selected' : ''} ${w.error || w.missing ? 'is-unavailable' : ''}`} aria-label={`${data.name}，${w.branch || 'detached HEAD'}`}>
    <NodeHandles type="target"/>
    <div className="node-top"><span className={`node-marker ${w.main ? 'main' : ''}`}><Icon name={w.main ? 'folder' : 'branch'} size={16}/></span><span className="node-title">{data.name}</span><span className="micro-tag">{w.main ? '主工作树' : w.owner === 'desk' ? 'Desk 创建' : '外部 / 未知'}</span></div>
    <div className="node-branch"><Icon name="branch" size={14}/><strong>{w.branch || 'detached HEAD'}</strong><code>{shortHead(w.head)}</code></div>
    <div className="node-path" title={w.path}>{w.path}</div>
    {w.error ? <div className="node-error">状态读取失败 · 点击查看</div> : <>
      <div className="change-counts"><span><b>{w.staged}</b> 已暂存</span><span><b>{w.unstaged}</b> 未暂存</span><span><b>{w.untracked}</b> 未跟踪</span></div>
      <div className="node-bottom"><span className={w.ahead === 0 ? 'quiet' : 'commit-ahead'}>{w.ahead === null || w.behind === null ? '提交关系不可用' : w.ahead === 0 ? `无独有提交 · 落后 ${w.behind}` : `领先 ${w.ahead} · 落后 ${w.behind}`}</span><span className={w.staged + w.unstaged + w.untracked === 0 ? 'clean-dot' : 'dirty-dot'}>{w.staged + w.unstaged + w.untracked === 0 ? '无未提交修改' : '有本地修改'}</span></div>
    </>}
    {(w.locked || w.missing || w.readOnly) && <div className="node-flags">{w.locked && <span>锁定</span>}{w.missing && <span>目录缺失</span>}{w.readOnly && <span><Icon name="lock" size={11}/>只读</span>}</div>}
  </div>;
}
function RepositoryNode({ data }: NodeProps<Node<{ name: string; count: number; managed: boolean }>>) {
  return <div className="repository-node"><NodeHandles type="source"/><div className="repo-node-symbol"><Icon name="branch" size={23}/></div><span className="repo-node-eyebrow">当前仓库</span><strong>{data.name}</strong><span>{data.count} 个并列工作树</span><div className="repo-node-footer"><i/>{data.managed ? '管理模式' : '只读浏览'}</div></div>;
}
const nodeTypes = { worktree: WorktreeNode, repository: RepositoryNode };
function appearanceVariables(appearance: Appearance): React.CSSProperties {
  return {
    '--canvas-bg': appearance.canvasBackground, '--chrome-bg': appearance.chromeBackground,
    '--node-bg': appearance.nodeBackground,
    '--repository-bg': appearance.repositoryBackground, '--node-border': appearance.nodeBorderColor,
    '--edge-color': appearance.edgeColor, '--node-title': appearance.titleColor,
    '--node-branch': appearance.branchColor, '--node-path': appearance.pathColor,
    '--node-commit': appearance.commitColor, '--node-count': appearance.countColor,
    '--node-label': appearance.labelColor, '--node-status': appearance.statusColor,
    '--node-radius': appearance.nodeShape === 'square' ? '0px' : '11px',
    '--repository-radius': appearance.nodeShape === 'square' ? '0px' : '17px',
  } as React.CSSProperties;
}
function alignmentNode(node: Node, position = node.position): AlignmentNode {
  return { id: node.id, position, width: node.measured?.width || node.width || 0, height: node.measured?.height || node.height || 0 };
}
function connectionHandles(source: Node, target: Node): Pick<Edge, 'sourceHandle' | 'targetHandle'> {
  const bounds = (node: Node) => {
    const width = node.measured?.width ?? node.width ?? (node.type === 'repository' ? 205 : 306);
    const height = node.measured?.height ?? node.height ?? 200;
    return { x: node.position.x + width / 2, y: node.position.y + height / 2, width, height };
  };
  const from = bounds(source), to = bounds(target);
  const dx = to.x - from.x, dy = to.y - from.y;
  // Account for both card sizes so vertically separated wide cards use top/bottom handles.
  if (Math.abs(dx) * (from.height + to.height) >= Math.abs(dy) * (from.width + to.width)) {
    return dx < 0 ? { sourceHandle: Position.Left, targetHandle: Position.Right } : { sourceHandle: Position.Right, targetHandle: Position.Left };
  }
  return dy < 0 ? { sourceHandle: Position.Top, targetHandle: Position.Bottom } : { sourceHandle: Position.Bottom, targetHandle: Position.Top };
}

type Modal = 'add' | 'create' | 'manage' | 'forget' | 'logs' | 'quit' | null;
type GraphMenu = { x: number; y: number; nodeId: string | null; sequence: number };
type LogEntry = { time: string; action: string; repoId: string; ok: boolean; exitCode: number; message: string };

function App() {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [appearance, setAppearance] = useState<Appearance>({ ...DEFAULT_APPEARANCE });
  const [savedAppearance, setSavedAppearance] = useState<Appearance>({ ...DEFAULT_APPEARANCE });
  const [appearanceReady, setAppearanceReady] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [appearanceBusy, setAppearanceBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const exportLock = useRef(false);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [graphMenu, setGraphMenu] = useState<GraphMenu | null>(null);
  const menuSequence = useRef(0);
  const closeGraphMenu = useCallback(() => setGraphMenu(null), []);
  const [focusDisplayName, setFocusDisplayName] = useState<string | null>(null);
  const [alignmentGuides, setAlignmentGuides] = useState<Pick<AlignmentResult, 'vertical' | 'horizontal'>>({});
  const dragNodeId = useRef<string | null>(null);
  const finalDragPosition = useRef<{ id: string; position: { x: number; y: number } } | null>(null);

  const [repoId, setRepoId] = useState('');
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [nodes, setNodes] = useState<Node[]>([]);
  const [layout, setLayout] = useState<Layout>({ positions: {}, names: {} });
  const layoutRef = useRef<Layout>(layout);
  const [saved, setSaved] = useState('布局已保存');
  const flowRef = useRef<ReactFlowInstance | null>(null);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const repoRef = useRef(repoId); repoRef.current = repoId;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [modal, setModal] = useState<Modal>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [newRepoPath, setNewRepoPath] = useState('');
  const [createForm, setCreateForm] = useState({ start: '', branch: '', path: '' });
  const [taskTexts, setTaskTexts] = useState<Record<string, string>>({});
  const [commitTexts, setCommitTexts] = useState<Record<string, string>>({});
  const [identity, setIdentity] = useState({ name: '', email: '' });
  const [showIdentity, setShowIdentity] = useState(false);
  const [chosenFiles, setChosenFiles] = useState<Record<string, string[]>>({});
  const [detailTab, setDetailTab] = useState<'changes' | 'actions'>('changes');
  const [diffMode, setDiffMode] = useState<'working' | 'staged'>('working');
  const [diffFile, setDiffFile] = useState<string | null>(null);
  const [diff, setDiff] = useState<DiffResult | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState('');
  const diffSequence = useRef(0);
  const [mergeSource, setMergeSource] = useState('');
  const [mergeTarget, setMergeTarget] = useState('');
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [stopped, setStopped] = useState(false);
  const initialLayout = useRef(false);
  const [rename, setRename] = useState('');
  const selected = snapshot?.worktrees.find(w => w.id === selectedId);
  const repo = snapshot?.repo || repos.find(r => r.id === repoId);
  const currentFiles = selected?.files.filter(diffMode === 'staged' ? hasStaged : hasWorking) || [];
  const selection = selected ? chosenFiles[selected.id] || [] : [];
  const canWrite = !!(repo?.managed && selected && !selected.readOnly && !selected.locked && !selected.missing && !selected.error);
  const savingQueue = useRef(Promise.resolve());
  const operationLock = useRef(false);
  const run = async (work: () => Promise<void>) => {
    if (operationLock.current || exportLock.current) return;
    operationLock.current = true; setPending(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : '操作失败，请查看本地服务。'); }
    finally { operationLock.current = false; setPending(false); }
  };
  const notify = (message: string) => { setToast(message); };
  const exportPdf = async () => {
    if (exportLock.current || !snapshot || loading || pending || appearanceBusy) return;
    const viewport = canvasRef.current?.querySelector<HTMLElement>('.react-flow__viewport');
    const graphNodes = flowRef.current?.getNodes();
    if (!viewport || !graphNodes?.length) { setError('工作树布局尚未准备好，请稍后再导出。'); return; }
    exportLock.current = true; setExporting(true); setError(''); closeGraphMenu();
    try {
      const { exportPanoramaPdf } = await import('./exportPdf');
      const filename = await exportPanoramaPdf({ viewport, nodes: graphNodes, snapshot, appearance });
      notify(`已导出 ${filename}`);
    } catch (error) { setError(error instanceof Error ? error.message : 'PDF 导出失败，请稍后重试。'); }
    finally { exportLock.current = false; setExporting(false); }
  };
  useEffect(() => {
    let alive = true;
    api<Appearance>('/api/appearance').then(value => { if (alive) { setAppearance(value); setSavedAppearance(value); } })
      .catch(error => { if (alive) setError(`无法读取已保存外观：${error.message}。暂用默认外观，请刷新后重试。`); })
      .finally(() => { if (alive) setAppearanceReady(true); });
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    if (!appearance.snapEnabled) { setAlignmentGuides({}); finalDragPosition.current = null; }
  }, [appearance.snapEnabled]);
  const closeAppearance = () => {
    if (appearanceBusy) return;
    setAppearance(savedAppearance); setAppearanceOpen(false); setAlignmentGuides({});
  };
  const openAppearance = () => {
    if (!appearanceReady || appearanceBusy || exportLock.current) return;
    if (appearanceOpen) { closeAppearance(); return; }
    setSelectedId(null); setDiffFile(null); setAppearance({ ...savedAppearance }); setAppearanceOpen(true);
  };
  const saveAppearance = async (value: Appearance) => {
    setAppearanceBusy(true);
    try {
      const saved = await api<Appearance>('/api/appearance', 'PUT', value);
      setSavedAppearance(saved); setAppearance(saved);
      return saved;
    } finally { setAppearanceBusy(false); }
  };

  useEffect(() => { if (toast) { const timer = setTimeout(() => setToast(''), 4500); return () => clearTimeout(timer); } }, [toast]);

  const persist = useCallback((next: Layout, id = repoRef.current) => {
    layoutRef.current = next; setLayout(next); setSaved('正在保存…');
    savingQueue.current = savingQueue.current.catch(() => {}).then(async () => {
      try { await api(`/api/repos/${encodeURIComponent(id)}/layout`, 'PUT', next); if (repoRef.current === id) setSaved('布局已保存'); }
      catch (e) { if (repoRef.current === id) { setSaved('布局保存失败'); setError((e as Error).message); } }
    });
  }, []);
  const changeNodes = (changes: NodeChange<Node>[]) => {
    const currentNodes = flowRef.current?.getNodes() || nodes;
    const nextChanges = changes.map(change => {
      if (change.type !== 'position' || !change.position || !appearance.snapEnabled || !(change.dragging || dragNodeId.current === change.id)) return change;
      const current = currentNodes.find(node => node.id === change.id);
      if (!current) return change;
      const result = snapNodePosition(alignmentNode(current, change.position), currentNodes.map(node => alignmentNode(node)), 8 / (flowRef.current?.getZoom() || 1));
      finalDragPosition.current = { id: change.id, position: result.position };
      setAlignmentGuides({ vertical: result.vertical, horizontal: result.horizontal });
      return { ...change, position: result.position };
    });
    setNodes(old => applyNodeChanges(nextChanges, old));
  };
  const finishNodeDrag = (node: Node) => {
    const position = appearance.snapEnabled && finalDragPosition.current?.id === node.id ? finalDragPosition.current.position : node.position;
    setNodes(old => old.map(item => item.id === node.id ? { ...item, position } : item));
    persist({ ...layoutRef.current, positions: { ...layoutRef.current.positions, [node.id]: position } });
    dragNodeId.current = null; finalDragPosition.current = null; setAlignmentGuides({});
  };
  const refresh = useCallback(async (id = repoRef.current) => {
    if (!id) return;
    setLoading(true); setError('');
    try {
      const next = await api<Snapshot>(`/api/repos/${encodeURIComponent(id)}/snapshot`);
      if (repoRef.current === id) { setSnapshot(next); setRepos(old => old.map(r => r.id === next.repo.id ? next.repo : r)); }
    } catch (e) { if (repoRef.current === id) setError((e as Error).message); }
    finally { if (repoRef.current === id) setLoading(false); }
  }, []);
  useEffect(() => {
    api<{ repos: Repo[]; warning?: string }>('/api/repos').then(({ repos: list, warning }) => {
      if (warning) setError(warning);
      setRepos(list); const remembered = localStorage.getItem('worktree-desk-repository');
      setRepoId(list.find(r => r.id === remembered)?.id || list[0]?.id || '');
      if (!list.length) setLoading(false);
    }).catch(e => { setError(e.message); setLoading(false); });
  }, []);
  useEffect(() => {
    if (!repoId) return;
    localStorage.setItem('worktree-desk-repository', repoId);
    let alive = true;
    setLoading(true); setSnapshot(null); setNodes([]); setSelectedId(null); setDiffFile(null); setDiff(null); setError(''); initialLayout.current = false;
    Promise.all([api<Snapshot>(`/api/repos/${encodeURIComponent(repoId)}/snapshot`), api<Layout>(`/api/repos/${encodeURIComponent(repoId)}/layout`)]).then(([data, nextLayout]) => {
      if (!alive) return;
      const fullLayout = { positions: nextLayout.positions || {}, names: nextLayout.names || {}, viewport: nextLayout.viewport };
      layoutRef.current = fullLayout; setLayout(fullLayout); setSnapshot(data); setSaved('布局已保存');
    }).catch(e => { if (alive) setError(e.message); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [repoId]);
  useEffect(() => {
    if (!snapshot) return;
    const positions = autoPositions(snapshot.worktrees);
    setNodes(old => {
      const previous = new Map(old.map(n => [n.id, n.position]));
      return [{ id: 'repository', type: 'repository', position: previous.get('repository') || layout.positions.repository || positions.repository, data: { name: snapshot.repo.name, count: snapshot.worktrees.length, managed: snapshot.repo.managed }, selectable: false }, ...snapshot.worktrees.map(w => ({ id: w.id, type: 'worktree', position: previous.get(w.id) || layout.positions[w.id] || positions[w.id], data: { worktree: w, name: layout.names[w.id] || baseName(w.path), selected: selectedId === w.id, base: snapshot.repo.base }, selected: selectedId === w.id }))];
    });
    if (selectedId && !snapshot.worktrees.some(w => w.id === selectedId)) setSelectedId(null);
  }, [snapshot, selectedId, layout.names]);
  useEffect(() => {
    if (!selected) return;
    setRename(layoutRef.current.names[selected.id] || baseName(selected.path));
    setMergeSource(selected.id);
    setMergeTarget(snapshotRef.current?.worktrees.find(w => w.id !== selected.id && w.main)?.id || snapshotRef.current?.worktrees.find(w => w.id !== selected.id)?.id || '');
    setDiffFile(null); setDiff(null); setDiffError(''); setDiffMode('working');
  }, [selectedId]);
  useEffect(() => {
    if (diffFile && selected && !currentFiles.some(f => f.path === diffFile)) { setDiffFile(null); setDiff(null); }
  }, [snapshot, diffMode, selectedId]);

  const loadDiff = useCallback(async (path: string, mode: 'working' | 'staged', reveal = false) => {
    if (!selectedId) return;
    const seq = ++diffSequence.current;
    setDiffFile(path); setDiffLoading(true); setDiffError(''); setDiff(null);
    try {
      const query = new URLSearchParams({ worktreeId: selectedId, path, staged: String(mode === 'staged'), allowSensitive: String(reveal) });
      const result = await api<DiffResult>(`/api/repos/${encodeURIComponent(repoId)}/diff?${query}`);
      if (seq === diffSequence.current) setDiff(result);
    } catch (e) { if (seq === diffSequence.current) setDiffError((e as Error).message); }
    finally { if (seq === diffSequence.current) setDiffLoading(false); }
  }, [selectedId, repoId]);
  useEffect(() => {
    if (diffFile) void loadDiff(diffFile, diffMode);
    return () => { diffSequence.current++; };
  }, [snapshot?.updatedAt]);
  const selectWorktree = (id: string) => { if (appearanceBusy) return; if (appearanceOpen) closeAppearance(); setSelectedId(id); setDetailTab('changes'); };
  const requestPreview = (input: ActionInput) => run(async () => {
    const result = await api<Preview>('/api/preview', 'POST', input); setPreview(result); setAcknowledged(false);
  });
  const execute = () => run(async () => {
    if (!preview) return;
    const token = preview.token;
    try {
      const result = await api<{ ok: boolean; message: string; exitCode: number; warning?: boolean }>('/api/execute', 'POST', { token });
      if (!result.ok) { await refresh(); throw new Error(`${result.message}（退出状态 ${result.exitCode}）`); }
      notify(result.message || '操作已完成');
      setModal(null);
      if (selectedId) setChosenFiles(old => ({ ...old, [selectedId]: [] }));
      await refresh();
      if (result.warning) setError(result.message);
    } finally {
      // A confirmation token is consumed once, including failed requests.
      setPreview(null);
    }
  });
  const copy = async (value: string) => {
    try { await navigator.clipboard.writeText(value); notify('已复制到剪贴板'); }
    catch { setError('无法访问剪贴板，请在目录文字上选择并复制。'); }
  };
  const arrange = () => {
    if (!snapshot || exportLock.current) return;
    const positions = autoPositions(snapshot.worktrees);
    setNodes(old => old.map(n => ({ ...n, position: positions[n.id] || n.position })));
    persist({ ...layoutRef.current, positions, viewport: undefined });
    setTimeout(() => void flowRef.current?.fitView({ padding: .2, maxZoom: 1, duration: 350 }), 40);
  };
  const openModal = (kind: Modal, start?: string) => {
    if (exportLock.current) return;
    setError(''); setAcknowledged(false); setModal(kind);
    if (kind === 'create') setCreateForm(old => ({ ...old, start: start ?? (old.start || repo?.base || snapshot?.branches[0] || '') }));
    if (kind === 'logs') void run(async () => { const result = await api<{ entries: LogEntry[] }>('/api/logs'); setLogs(result.entries); });
  };
  const saveName = () => {
    if (!selected) return;
    const value = rename.trim();
    if (!value) { setRename(layout.names[selected.id] || baseName(selected.path)); return; }
    if (value !== layout.names[selected.id]) persist({ ...layoutRef.current, names: { ...layoutRef.current.names, [selected.id]: value } });
  };
  const updateBase = (base: string) => run(async () => {
    const result = await api<{ repo: Repo }>(`/api/repos/${encodeURIComponent(repoId)}`, 'PATCH', { base: base || null });
    setRepos(old => old.map(r => r.id === repoId ? result.repo : r)); await refresh();
  });
  const closeModal = () => { if (!pending) { setModal(null); setPreview(null); setError(''); } };
  useEffect(() => {
    if (!modal && !preview) return;
    const previous = document.activeElement as HTMLElement | null;
    const timer = setTimeout(() => {
      const first = document.querySelector<HTMLElement>('.modal-body input:not(:disabled), .modal-body textarea:not(:disabled), .modal-footer button:not(:disabled)');
      first?.focus();
    }, 30);
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !operationLock.current) { setModal(null); setPreview(null); setError(''); }
      if (event.key === 'Tab') {
        const focusable = Array.from(document.querySelectorAll<HTMLElement>('.modal button:not(:disabled), .modal input:not(:disabled), .modal textarea:not(:disabled), .modal select:not(:disabled), .modal [tabindex="0"]'));
        const first = focusable[0], last = focusable.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    window.addEventListener('keydown', keyboard);
    return () => { clearTimeout(timer); window.removeEventListener('keydown', keyboard); previous?.focus(); };
  }, [modal, preview?.token]);
  useEffect(() => { closeGraphMenu(); }, [repoId, snapshot?.updatedAt, modal, preview, appearanceOpen, closeGraphMenu]);
  useEffect(() => {
    if (graphMenu?.nodeId && graphMenu.nodeId !== 'repository' && !snapshot?.worktrees.some(w => w.id === graphMenu.nodeId)) closeGraphMenu();
  }, [snapshot, graphMenu?.nodeId, closeGraphMenu]);
  useEffect(() => {
    if (!focusDisplayName || selectedId !== focusDisplayName) return;
    const frame = requestAnimationFrame(() => {
      const input = document.getElementById('display-name') as HTMLInputElement | null;
      input?.focus(); input?.select(); setFocusDisplayName(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [focusDisplayName, selectedId]);
  const showGraphMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault(); event.stopPropagation();
    if (modal || preview) return;
    const node = (event.target as HTMLElement).closest<HTMLElement>('.react-flow__node');
    setGraphMenu({ x: event.clientX, y: event.clientY, nodeId: node?.dataset.id || null, sequence: ++menuSequence.current });
  };
  const graphMenuKeyboard = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault(); event.stopPropagation();
    if (modal || preview) return;
    const node = (event.target as HTMLElement).closest<HTMLElement>('.react-flow__node');
    const bounds = (node || event.currentTarget).getBoundingClientRect();
    setGraphMenu({ x: Math.max(8, bounds.left + Math.min(bounds.width / 2, 100)), y: Math.max(8, bounds.top + Math.min(bounds.height / 2, 60)), nodeId: node?.dataset.id || null, sequence: ++menuSequence.current });
  };
  const menuWorktree = graphMenu?.nodeId ? snapshot?.worktrees.find(w => w.id === graphMenu.nodeId) : undefined;
  const menuBusy = pending || appearanceBusy || exporting;
  const createDisabledReason = !snapshot || loading ? '正在读取仓库状态' : !repo?.managed ? '请先在仓库设置中启用管理' : menuBusy ? '请等待当前操作完成' : '';
  const inspectWorktree = (w: Worktree, actions = false, rename = false) => {
    selectWorktree(w.id);
    if (actions) setDetailTab('actions');
    if (rename) setFocusDisplayName(w.id);
  };
  const openFolder = (w: Worktree) => void run(async () => { await api('/api/open', 'POST', { repoId, worktreeId: w.id }); });
  const graphViewItems: ContextMenuItem[] = [
    { id: 'zoom-in', label: '放大', icon: <Icon name="plus" size={15}/>, disabled: !snapshot || menuBusy, onSelect: () => void flowRef.current?.zoomIn({ duration: 180 }) },
    { id: 'zoom-out', label: '缩小', icon: <Icon name="minus" size={15}/>, disabled: !snapshot || menuBusy, onSelect: () => void flowRef.current?.zoomOut({ duration: 180 }) },
    { id: 'fit', label: '适应画布', icon: <Icon name="fit" size={15}/>, disabled: !snapshot || menuBusy, onSelect: () => void flowRef.current?.fitView({ padding: .2, maxZoom: 1, duration: 300 }) },
    { id: 'arrange', label: '自动排列', icon: <Icon name="arrange" size={15}/>, disabled: !snapshot || menuBusy, reason: '重新排列节点并保存显示布局', onSelect: arrange },
    { id: 'appearance', label: '外观设置…', icon: <Icon name="palette" size={15}/>, separatorBefore: true, disabled: !appearanceReady || menuBusy, onSelect: () => { if (!appearanceOpen) openAppearance(); } },
    { id: 'refresh', label: '刷新 Git 状态', icon: <Icon name="refresh" size={15}/>, disabled: !repoId || loading || menuBusy, onSelect: () => void refresh() },
    { id: 'export-pdf', label: '导出全景 PDF', icon: <Icon name="download" size={15}/>, separatorBefore: true, disabled: !snapshot || loading || menuBusy, onSelect: () => void exportPdf() },
  ];
  const mainWorktree = snapshot?.worktrees.find(w => w.path === repo?.path);
  const graphMenuItems: ContextMenuItem[] = menuWorktree ? [
    { id: 'changes', label: '查看改动', icon: <Icon name="file" size={15}/>, disabled: menuBusy, onSelect: () => inspectWorktree(menuWorktree) },
    { id: 'actions', label: '工作树操作…', icon: <Icon name="dots" size={15}/>, disabled: menuBusy, onSelect: () => inspectWorktree(menuWorktree, true) },
    { id: 'rename', label: '修改显示名称…', icon: <Icon name="file" size={15}/>, disabled: menuBusy, reason: '仅修改显示名称，不更改目录或分支', onSelect: () => inspectWorktree(menuWorktree, false, true) },
    { id: 'finder', label: '在 Finder 中打开', icon: <Icon name="folder" size={15}/>, separatorBefore: true, disabled: menuBusy || menuWorktree.missing || !!menuWorktree.error, reason: menuWorktree.missing || menuWorktree.error ? '工作树目录不可用' : undefined, onSelect: () => openFolder(menuWorktree) },
    { id: 'copy-path', label: '复制目录', icon: <Icon name="copy" size={15}/>, onSelect: () => void copy(menuWorktree.path) },
    { id: 'copy-branch', label: '复制分支名', icon: <Icon name="branch" size={15}/>, disabled: !menuWorktree.branch, reason: !menuWorktree.branch ? '当前处于 detached HEAD，没有分支名' : undefined, onSelect: () => void copy(menuWorktree.branch || '') },
    { id: 'copy-head', label: '复制提交编号', icon: <Icon name="copy" size={15}/>, disabled: !menuWorktree.head, reason: !menuWorktree.head ? '当前没有可用提交' : undefined, onSelect: () => void copy(menuWorktree.head) },
    { id: 'create-from', label: menuWorktree.branch ? '从此分支新建工作树…' : '从此提交新建工作树…', icon: <Icon name="plus" size={15}/>, separatorBefore: true, disabled: !!createDisabledReason || !!menuWorktree.error || !menuWorktree.head, reason: createDisabledReason || (menuWorktree.error || !menuWorktree.head ? '当前没有可靠的起始版本' : '基于已提交版本，下一步填写新分支与目录'), onSelect: () => openModal('create', menuWorktree.branch || menuWorktree.head) },
    graphViewItems[5],
  ] : [
    { id: 'create', label: '新建工作树…', icon: <Icon name="plus" size={15}/>, disabled: !!createDisabledReason, reason: createDisabledReason, onSelect: () => openModal('create') },
    ...(graphMenu?.nodeId === 'repository' ? [
      { id: 'repo-path', label: '复制仓库目录', icon: <Icon name="copy" size={15}/>, disabled: !repo, onSelect: () => void copy(repo?.path || '') },
      { id: 'repo-finder', label: '在 Finder 中打开', icon: <Icon name="folder" size={15}/>, disabled: !mainWorktree || !!mainWorktree.missing || !!mainWorktree.error || menuBusy, reason: !mainWorktree || mainWorktree.missing || mainWorktree.error ? '仓库目录不可用' : undefined, onSelect: () => { if (mainWorktree) openFolder(mainWorktree); } },
    ] : []),
    ...graphViewItems.map((item, index) => index === 0 ? { ...item, separatorBefore: true } : item),
  ];
  const modalTitle = preview?.title || ({ add: '添加本地仓库', create: '创建任务工作树', manage: repo?.managed ? '切换为只读浏览' : '启用仓库管理', forget: '从列表取消显示', logs: '操作记录', quit: '退出 Worktree Desk' }[modal || 'add']);
  const repositoryNode = nodes.find(node => node.id === 'repository');
  const edges: Edge[] = repositoryNode ? nodes.filter(node => node.type === 'worktree').map(node => {
    return {
      id: `edge-${node.id}`, source: repositoryNode.id, target: node.id,
      ...connectionHandles(repositoryNode, node),
      type: appearance.edgeType === 'bezier' ? 'default' : appearance.edgeType,
      style: { stroke: appearance.edgeColor, strokeWidth: appearance.edgeWidth, strokeDasharray: appearance.edgePattern === 'dashed' ? '8 5' : appearance.edgePattern === 'dotted' ? '1 6' : undefined, strokeLinecap: 'round' },
      selectable: false,
    };
  }) : [];
  if (stopped) return <main className="stopped"><div className="brand-mark"><Icon name="branch" size={27}/></div><h1>Worktree Desk 已退出</h1><p>本地服务已安全停止。双击应用即可再次打开。</p><span className="muted">现在可以关闭此页面。</span></main>;
  return <div className="app-shell">
    <header className="app-header"><div className="brand"><div className="brand-mark"><Icon name="branch" size={22}/></div><div><strong>Worktree Desk</strong><span>本地工作树桌面</span></div></div><div className="header-repo"><label className="sr-only" htmlFor="repo-select">当前仓库</label><select id="repo-select" value={repoId} onChange={e => setRepoId(e.target.value)} disabled={pending || exporting}>{!repos.length && <option value="">选择仓库</option>}{repos.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select><button className="icon-button" title="添加本地仓库" aria-label="添加本地仓库" disabled={pending} onClick={() => openModal('add')}><Icon name="plus"/></button></div><div className="header-actions"><button className={`button subtle appearance-button ${appearanceOpen ? 'is-active' : ''}`} aria-label="外观" aria-expanded={appearanceOpen} aria-controls="appearance-panel" disabled={!appearanceReady || appearanceBusy || exporting} onClick={openAppearance}><Icon name="palette" size={17}/><span>外观</span></button><span className="local-badge"><i/>仅在本机运行</span><button className="button subtle refresh-button" aria-label={loading ? "正在刷新状态" : "刷新状态"} title="刷新真实 Git 状态" disabled={loading || pending || exporting || !repoId} onClick={() => void refresh()}><Icon name="refresh"/><span>{loading ? '读取中' : '刷新状态'}</span></button><button className="icon-button" aria-label="查看操作记录" title="操作记录" onClick={() => openModal('logs')}><Icon name="log"/></button><button className="icon-button" aria-label="退出程序" title="退出程序" onClick={() => openModal('quit')}><Icon name="power"/></button></div></header>
    <div className="repo-bar"><div className="repo-location"><Icon name="folder" size={15}/><span title={repo?.path}>{repo?.path || '添加一个 Git 仓库，开始查看工作树'}</span></div>{repo && <div className="repo-controls"><button className={`permission-badge ${repo.managed ? 'managed' : ''}`} disabled={pending} onClick={() => openModal('manage')}><Icon name="lock" size={12}/>{repo.managed ? '管理已启用' : '只读浏览'}<span>设置</span></button><button className="text-button muted" disabled={pending} onClick={() => openModal('forget')}>取消显示</button></div>}</div>
    {error && !modal && !preview && <div role="alert" className="global-error"><span>{error}</span><button className="icon-button" aria-label="关闭错误提示" onClick={() => setError('')}><Icon name="close" size={15}/></button></div>}
    <main className={`workspace ${selected || appearanceOpen ? 'with-inspector' : ''}`}>
      <section className="graph-panel" aria-label="工作树脑图" style={appearanceVariables(appearance)}>
        <div className="canvas-top"><div className="canvas-heading"><div><span className="eyebrow">工作空间</span><h1>工作树全景 <span>{snapshot?.worktrees.length || 0}</span></h1></div><div className="canvas-heading-actions"><button className="button export-pdf-button" onClick={() => void exportPdf()} disabled={!snapshot || loading || pending || exporting || appearanceBusy} title="导出所有工作树，保留当前布局和外观"><Icon name="download" size={16}/>{exporting ? '正在导出…' : '导出 PDF'}</button><button className="button primary" onClick={() => openModal('create')} disabled={!snapshot || !repo?.managed || pending || exporting} title={!repo?.managed ? '先在只读浏览设置中启用管理' : '创建新的任务工作树'}><Icon name="plus" size={16}/>新建工作树</button></div></div>
        {snapshot && !repo?.managed && <div className="readonly-note"><Icon name="lock" size={13}/>当前为只读浏览。查看改动不会修改仓库。</div>}</div>
        <div className="canvas-surface" ref={canvasRef} tabIndex={0} aria-label="工作树画布，右键或按 Shift+F10 打开快捷菜单" onContextMenu={showGraphMenu} onKeyDownCapture={graphMenuKeyboard}>{snapshot && nodes.length > 0 ? <ReactFlow<Node, Edge> nodes={nodes} nodeTypes={nodeTypes} edges={edges} onInit={instance => { flowRef.current = instance; initialLayout.current = true; }} onNodesChange={changeNodes} snapToGrid={appearance.snapEnabled} snapGrid={[appearance.gridSize, appearance.gridSize]} onNodeDragStart={(_, node) => { dragNodeId.current = node.id; finalDragPosition.current = null; setAlignmentGuides({}); }} onNodeClick={(event, node) => { if (!exporting && event.button === 0 && node.type === 'worktree') selectWorktree(node.id); }} onNodeDragStop={(_, node) => finishNodeDrag(node)} onMoveEnd={(_, viewport: Viewport) => { if (initialLayout.current) persist({ ...layoutRef.current, viewport }); }} minZoom={0.25} maxZoom={1.6} deleteKeyCode={null} nodesConnectable={false} nodesDraggable={!exporting} edgesReconnectable={false} selectionOnDrag={false} panOnDrag={exporting ? false : [0, 1]} zoomOnScroll={!exporting} zoomOnPinch={!exporting} zoomOnDoubleClick={!exporting} proOptions={{ hideAttribution: true }} fitView={!layout.viewport} defaultViewport={layout.viewport} fitViewOptions={{ padding: '25px', maxZoom: 1 }}><Background variant={BackgroundVariant.Dots} color={appearance.edgeColor} gap={appearance.gridSize} size={1} style={{ opacity: .45 }}/>{appearance.snapEnabled && (alignmentGuides.vertical !== undefined || alignmentGuides.horizontal !== undefined) && <ViewportPortal><div className="alignment-guides" aria-hidden="true">{alignmentGuides.vertical !== undefined && <div className="alignment-guide vertical" style={{ left: alignmentGuides.vertical, width: 1 / (flowRef.current?.getZoom() || 1) }}/>}{alignmentGuides.horizontal !== undefined && <div className="alignment-guide horizontal" style={{ top: alignmentGuides.horizontal, height: 1 / (flowRef.current?.getZoom() || 1) }}/>}</div></ViewportPortal>}</ReactFlow> : <div className="canvas-empty"><div className="empty-icon"><Icon name="branch" size={30}/></div><h2>{loading ? '正在读取真实 Git 状态' : repos.length ? '暂时无法显示仓库' : '给你的任务一个清晰的位置'}</h2><p>{loading ? '工作树、文件改动与提交关系将呈现在这里。' : repos.length ? '请检查上方错误提示，或刷新后重试。' : '添加本地仓库，以脑图查看每个工作树。'}</p>{!loading && !repos.length && <button className="button primary" onClick={() => openModal('add')}><Icon name="plus" size={16}/>添加本地仓库</button>}{!loading && !!repos.length && <button className="button" onClick={() => void refresh()}>重新读取</button>}</div>}{exporting && <div className="pdf-export-overlay" role="status">正在生成全景 PDF…</div>}</div>
        <div className="canvas-footer"><div className="canvas-legend"><span><i/>连线仅表示仓库归属</span><span className="save-label">{saved}</span></div><div className="canvas-tools" inert={exporting}><button className="icon-button" aria-label="缩小脑图" title="缩小" onClick={() => void flowRef.current?.zoomOut({ duration: 180 })}><Icon name="minus" size={15}/></button><button className="icon-button" aria-label="放大脑图" title="放大" onClick={() => void flowRef.current?.zoomIn({ duration: 180 })}><Icon name="plus" size={15}/></button><span className="toolbar-divider"/><button className="icon-button" aria-label="适应画布" title="适应画布" onClick={() => void flowRef.current?.fitView({ padding: .2, maxZoom: 1, duration: 300 })}><Icon name="fit" size={16}/></button><button className="icon-button" aria-label="自动排列并保存布局" title="自动排列并保存布局" disabled={!snapshot} onClick={arrange}><Icon name="arrange" size={16}/></button></div></div>
      </section>
      {selected && <aside className="inspector" aria-label="工作树详情"><div className="inspector-heading"><span className="eyebrow">工作树详情</span><button className="icon-button" aria-label="关闭工作树详情" onClick={() => { setSelectedId(null); setDiffFile(null); }}><Icon name="close"/></button></div><div className="inspector-summary"><label className="sr-only" htmlFor="display-name">工作树显示名称</label><input id="display-name" className="display-name" value={rename} maxLength={80} onChange={e => setRename(e.target.value)} onBlur={saveName} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} title="仅修改显示名称，不更改目录或分支"/><div className="branch-detail"><Icon name="branch" size={15}/><strong>{selected.branch || 'detached HEAD'}</strong><code>{shortHead(selected.head)}</code></div><p className="detail-path">{selected.path}</p><div className="quick-actions"><button className="button compact" disabled={pending || selected.missing} onClick={() => void run(async () => { await api('/api/open', 'POST', { repoId, worktreeId: selected.id }); })}><Icon name="folder" size={14}/>打开 Finder</button><button className="button compact" onClick={() => void copy(selected.path)}><Icon name="copy" size={14}/>复制目录</button><button className="icon-button" title="复制分支与版本" aria-label="复制分支与版本" onClick={() => void copy(`分支：${selected.branch || 'detached HEAD'}\n版本：${selected.head}`)}><Icon name="branch" size={15}/></button></div><div className="detail-flags"><span>{selected.main ? '主工作树' : selected.owner === 'desk' ? '由 Worktree Desk 创建' : '外部 / 未知来源'}</span>{selected.readOnly && <span>只读</span>}{selected.locked && <span className="warn-text">已锁定</span>}{selected.missing && <span className="warn-text">目录缺失</span>}</div>{selected.error && <div className="notice danger">{selected.error}</div>}<div className="relation-summary"><span>相对 {repo?.base || '未选择基准'}</span><strong>{selected.ahead === null || selected.behind === null ? '提交关系不可用' : `领先 ${selected.ahead} · 落后 ${selected.behind}`}</strong></div></div><nav className="inspector-tabs" aria-label="详情分类"><button className={detailTab === 'changes' ? 'active' : ''} onClick={() => setDetailTab('changes')}>文件改动 <span>{selected.files.length}</span></button><button className={detailTab === 'actions' ? 'active' : ''} onClick={() => setDetailTab('actions')}>工作树操作</button></nav><div className="inspector-content">
        {detailTab === 'changes' ? <><div className="section-top"><div className="segmented"><button className={diffMode === 'working' ? 'active' : ''} onClick={() => { setDiffMode('working'); setDiffFile(null); setDiff(null); }}>未暂存 / 未跟踪</button><button className={diffMode === 'staged' ? 'active' : ''} onClick={() => { setDiffMode('staged'); setDiffFile(null); setDiff(null); }}>已暂存 · {selected.staged}</button></div></div>{currentFiles.length ? <><div className="file-list">{currentFiles.map(file => <div className={`file-row ${diffFile === file.path ? 'selected' : ''}`} key={file.path}>{diffMode === 'working' && <input type="checkbox" aria-label={`选择文件 ${file.path}`} disabled={!canWrite || pending} checked={selection.includes(file.path)} onChange={e => setChosenFiles(old => ({ ...old, [selected.id]: e.target.checked ? [...(old[selected.id] || []), file.path] : (old[selected.id] || []).filter(p => p !== file.path) }))}/>}<button className="file-select" title={file.path} onClick={() => void loadDiff(file.path, diffMode)}><span className={`file-status ${file.untracked ? 'untracked' : ''}`}>{file.untracked ? '?' : diffMode === 'staged' ? file.index : file.working}</span><span>{file.originalPath ? `${file.originalPath} → ` : ''}{file.path}</span><span className="file-chevron">›</span></button></div>)}</div>{diffMode === 'working' && <div className="stage-bar"><span>已选 {selection.filter(p => currentFiles.some(f => f.path === p)).length} 个文件</span><button className="button compact" disabled={!canWrite || pending || !selection.some(p => currentFiles.some(f => f.path === p))} onClick={() => void requestPreview({ action: 'stage', repoId, worktreeId: selected.id, files: selection.filter(p => currentFiles.some(f => f.path === p)) })}>预览暂存<Icon name="arrow" size={14}/></button></div>}</> : <div className="small-empty"><Icon name="check" size={22}/><strong>{diffMode === 'staged' ? '暂无已暂存内容' : '暂无未暂存或未跟踪文件'}</strong><p>{diffMode === 'staged' ? '选择需要的文件，确认后暂存。' : selected.staged ? '此工作树仍有已暂存内容，请切换查看。' : '当前工作区没有未提交修改。'}</p></div>}
        {diffFile && <section className="diff-section"><div className="diff-heading"><Icon name="file" size={13}/><span title={diffFile}>{diffFile}</span><button className="icon-button" aria-label="关闭差异" onClick={() => { diffSequence.current++; setDiffFile(null); setDiff(null); }}><Icon name="close" size={14}/></button></div><div className="diff-context">{diffMode === 'staged' ? '已暂存差异 · 将进入提交' : '工作目录差异 · 尚未暂存'}</div>{diffLoading && <p className="loading-line">正在按需读取差异…</p>}{diffError && <div className="notice danger">{diffError}</div>}{diff?.warning && <div className="notice warning">{diff.warning}{!diff.text && !diff.binary && !diff.truncated && /敏感|凭据|默认隐藏|sensitive|secret/i.test(diff.warning) && <button className="text-button" onClick={() => void loadDiff(diffFile, diffMode, true)}>我确认在本机显示此敏感文件</button>}</div>}{diff?.binary && <div className="notice">二进制文件不显示文本差异。</div>}{diff?.truncated && <div className="notice warning">内容过大，差异显示受到限制；请在本地编辑器中检查完整文件。</div>}{diff?.text && <pre className="diff-code" tabIndex={0}>{diff.text.split('\n').map((line, i) => <div key={i} className={line.startsWith('+') && !line.startsWith('+++') ? 'added' : line.startsWith('-') && !line.startsWith('---') ? 'removed' : line.startsWith('@@') ? 'hunk' : 'diff-meta'}><span className="diff-line-num">{i + 1}</span><span>{line || ' '}</span></div>)}</pre>}{diff && !diff.text && !diff.warning && !diff.binary && <p className="loading-line">此文件没有可显示的文本差异。</p>}</section>}
        <section className="commit-section"><div className="section-title"><h3>提交改动</h3><span>{selected.staged} 个已暂存文件</span></div><p className="helper">提交包含当前全部已暂存内容。下一步会列出实际范围，请逐项核对。</p><label className="sr-only" htmlFor="commit-message">提交说明</label><textarea id="commit-message" rows={3} placeholder="简短说明本次改动…" value={commitTexts[selected.id] || ''} onChange={e => setCommitTexts(old => ({ ...old, [selected.id]: e.target.value }))}/><button className="text-button identity-toggle" onClick={() => setShowIdentity(!showIdentity)}>{showIdentity ? '收起提交身份' : '需要指定本次提交身份？'}</button>{showIdentity && <div className="identity-fields"><label>姓名<input value={identity.name} onChange={e => setIdentity(old => ({ ...old, name: e.target.value }))} placeholder="你的姓名"/></label><label>邮箱<input type="email" value={identity.email} onChange={e => setIdentity(old => ({ ...old, email: e.target.value }))} placeholder="你的邮箱"/></label><p className="helper">仅用于这次提交，不修改 Git 配置。</p></div>}<button className="button primary full-width" disabled={!canWrite || pending || !selected.staged || !commitTexts[selected.id]?.trim()} onClick={() => void requestPreview({ action: 'commit', repoId, worktreeId: selected.id, message: commitTexts[selected.id], ...(showIdentity && (identity.name || identity.email) ? { identity } : {}) })}>预览全部已暂存内容<Icon name="arrow" size={15}/></button>{!repo?.managed && <p className="helper centered">启用仓库管理后可暂存与提交。</p>}</section></> : <>
        <section className="action-section"><div className="section-title"><h3>合并工作树</h3><span className="micro-tag">仅快进</span></div><p className="helper">把来源的已提交版本带到目标分支。目标必须干净，无法快进时会停止。</p><label>来源工作树<select value={mergeSource} onChange={e => setMergeSource(e.target.value)}>{snapshot?.worktrees.map(w => <option key={w.id} value={w.id}>{layout.names[w.id] || baseName(w.path)} · {w.branch || 'detached HEAD'}</option>)}</select></label><div className="merge-direction"><Icon name="arrow" size={16}/>合并到</div><label>目标工作树<select value={mergeTarget} onChange={e => setMergeTarget(e.target.value)}><option value="">选择目标工作树</option>{snapshot?.worktrees.filter(w => w.id !== mergeSource).map(w => <option key={w.id} value={w.id}>{layout.names[w.id] || baseName(w.path)} · {w.branch || 'detached HEAD'}</option>)}</select></label>{mergeTarget && <div className="target-path">目标目录：{snapshot?.worktrees.find(w => w.id === mergeTarget)?.path}</div>}<button className="button full-width" disabled={!repo?.managed || pending || !mergeSource || !mergeTarget || mergeSource === mergeTarget} onClick={() => void requestPreview({ action: 'merge', repoId, sourceId: mergeSource, targetId: mergeTarget })}>预览合并方向<Icon name="arrow" size={15}/></button></section>
        <section className="action-section"><h3>复制给 ChatGPT 的任务说明</h3><p className="helper">包含此目录、分支、版本和下面的任务描述。创建工作树不会自动创建或绑定聊天。</p><label className="sr-only" htmlFor="task-description">简短任务说明</label><textarea id="task-description" rows={3} placeholder="希望在这个工作树完成什么？" value={taskTexts[selected.id] || ''} onChange={e => setTaskTexts(old => ({ ...old, [selected.id]: e.target.value }))}/><button className="button full-width" onClick={() => void copy(`工作目录：${selected.path}\n分支：${selected.branch || 'detached HEAD'}\n当前版本：${selected.head}\n任务：${taskTexts[selected.id] || '（请填写任务）'}`)}><Icon name="copy" size={15}/>复制任务说明</button></section>
        <section className="action-section remove-section"><h3>移除工作树</h3><p className="helper">删除工作树目录，保留对应分支。仅支持移除由本程序创建且没有本地内容的工作树。</p>{selected.main ? <div className="notice">主工作树受到保护，无法移除。</div> : selected.owner !== 'desk' ? <div className="notice">此工作树来自外部或来源未知。请回原管理工具处理；本程序禁止移除和移动。</div> : selected.locked || selected.missing ? <div className="notice">此工作树已锁定或目录不可用，无法移除。</div> : <><div className="notice warning">“没有未提交修改”不代表没有本地数据。删除前还会检查被忽略的配置、数据库与日志。</div><button className="button danger-button full-width" disabled={!canWrite || pending} onClick={() => void requestPreview({ action: 'remove', repoId, worktreeId: selected.id })}>检查并预览移除</button></>}</section>
        </>}
      </div></aside>}
      {appearanceOpen && <AppearancePanel saved={savedAppearance} onPreview={setAppearance} onSave={saveAppearance} onCancel={closeAppearance} busy={appearanceBusy}/>}
    </main>
    <footer className="status-bar"><div><span className="status-dot"/>{loading ? '正在读取 Git…' : snapshot ? '已读取本机 Git 状态' : '等待仓库'}<span className="footer-separator">·</span><time className="refresh-time" dateTime={snapshot?.updatedAt}>{snapshot ? `最后刷新 ${new Date(snapshot.updatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : '离线可用 · 无云服务'}</time></div>{snapshot && <label className="base-select">比较基准<select aria-label="选择比较基准分支" value={repo?.base || ''} disabled={pending} onChange={e => void updateBase(e.target.value)}><option value="">未选择</option>{snapshot.branches.map(branch => <option key={branch} value={branch}>{branch}</option>)}</select></label>}</footer>
    {graphMenu && !modal && !preview && <ContextMenu key={graphMenu.sequence} x={graphMenu.x} y={graphMenu.y} title={menuWorktree ? (layout.names[menuWorktree.id] || baseName(menuWorktree.path)) : graphMenu.nodeId === 'repository' ? (repo?.name || '当前仓库') : '画布快捷菜单'} items={graphMenuItems} onClose={closeGraphMenu}/>}
    {toast && <div className="toast" role="status"><Icon name="check" size={17}/>{toast}</div>}
    {(modal || preview) && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) closeModal(); }}><section className={`modal ${modal === 'logs' && !preview ? 'logs-modal' : ''}`} role="dialog" aria-modal="true" aria-labelledby="modal-title"><div className="modal-heading"><div><span className="eyebrow">WORKTREE DESK</span><h2 id="modal-title">{modalTitle}</h2></div><button className="icon-button" aria-label="关闭确认窗口" disabled={pending} onClick={closeModal}><Icon name="close"/></button></div><div className="modal-body">{error && <div className="notice danger" role="alert">{error}</div>}
    {preview ? <><div className="preview-action"><span>{actionLabels[preview.action]}</span><span>执行前确认</span></div><dl className="preview-details">{preview.details.map((detail, i) => <div key={i}>{detail}</div>)}</dl>{preview.files && <div className="preview-files"><h3>{preview.action === 'commit' ? '实际提交范围 · 全部已暂存内容' : '本次涉及文件'} <span>{preview.files.length}</span></h3>{preview.files.length ? <ul>{preview.files.map((file, i) => <li key={`${i}-${file}`}><Icon name="file" size={13}/><span>{file}</span></li>)}</ul> : <p className="helper">没有文件。</p>}</div>}{preview.warnings.map((warning, i) => <div className="notice warning" key={i}>{warning}</div>)}<div className="notice">请先暂停正在修改相关目录的 GPT 任务和其他写入操作。本程序无法可靠检测所有聊天或后台进程。</div><label className="acknowledgement"><input type="checkbox" checked={acknowledged} onChange={e => setAcknowledged(e.target.checked)}/>我已核对来源、目标、目录及影响，并已暂停相关写入任务。</label><p className="helper">预览有效至 {new Date(preview.expiresAt).toLocaleTimeString('zh-CN')}。执行前会重新核对状态；变化后需重新预览。</p></> : modal === 'add' ? <><p className="modal-intro">输入本机 Git 仓库的完整目录。首次添加默认只读。</p><label>仓库目录<input autoFocus value={newRepoPath} onChange={e => setNewRepoPath(e.target.value)} placeholder="/Users/你的用户名/Documents/项目"/></label><p className="helper">只记录仓库位置，不移动目录，也不修改代码。</p></> : modal === 'create' ? <><p className="modal-intro">从已提交版本创建一个独立工作目录，用于新任务。</p><label>起始分支或提交<input autoFocus list="start-branches" value={createForm.start} onChange={e => setCreateForm(old => ({ ...old, start: e.target.value }))} placeholder="main 或提交编号"/><datalist id="start-branches">{snapshot?.branches.map(branch => <option key={branch} value={branch}/>)}</datalist></label><label>新任务分支名称<input value={createForm.branch} onChange={e => setCreateForm(old => ({ ...old, branch: e.target.value }))} placeholder="task/your-task"/></label><label>新工作树的完整目录<input value={createForm.path} onChange={e => setCreateForm(old => ({ ...old, path: e.target.value }))} placeholder={repo ? `${repo.path}-task` : '/Users/…/新工作树'}/></label><div className="notice">只基于已提交版本创建，不自动携带原目录的未提交内容。目标不能位于现有工作树内，也不能覆盖已有目录。</div></> : modal === 'manage' ? <><p className="modal-intro">{repo?.managed ? '关闭此仓库的 Git 写操作权限，保留查看与布局功能。' : '为此仓库启用创建、暂存、提交、合并与安全移除。每次操作仍需单独预览与确认。'}</p><div className="path-box">{repo?.path}</div>{!repo?.managed && <><div className="notice warning">这是磁盘上的真实仓库。请先暂停正在修改相关目录的 GPT 任务；本程序不能保证检测到所有聊天或后台进程。</div><label className="acknowledgement"><input type="checkbox" checked={acknowledged} onChange={e => setAcknowledged(e.target.checked)}/>我理解影响，并授权在此仓库中逐项确认 Git 写操作。</label></>}</> : modal === 'forget' ? <><p className="modal-intro">将 {repo?.name} 从管理器列表取消显示。</p><div className="path-box">{repo?.path}</div><div className="notice">不会删除磁盘文件、工作树或分支。之后可通过“添加本地仓库”重新显示。</div></> : modal === 'quit' ? <><p className="modal-intro">安全停止 Worktree Desk 的本地服务。</p><div className="notice">不会停止 AIoT 或其他程序。下次双击启动入口即可继续使用。</div></> : modal === 'logs' ? <>{logs.length ? <div className="logs-list">{[...logs].reverse().map((entry, i) => <div className="log-entry" key={i}><div><span className={entry.ok ? 'success-text' : 'warn-text'}>{entry.ok ? '已完成' : '失败'}</span><strong>{actionLabels[entry.action as keyof typeof actionLabels] || entry.action}</strong><time>{new Date(entry.time).toLocaleString('zh-CN')}</time></div><p>{entry.message}</p><span className="helper">退出状态 {entry.exitCode}</span></div>)}</div> : <div className="small-empty"><Icon name="log" size={24}/><strong>{pending ? '正在读取记录…' : '还没有操作记录'}</strong><p>通过本程序执行的 Git 写操作会记录结果。</p></div>}</> : null}
    </div><div className="modal-footer"><button className="button" disabled={pending} onClick={closeModal}>{modal === 'logs' && !preview ? '关闭' : '取消'}</button>{preview ? <button className={`button ${preview.action === 'remove' ? 'danger-button' : 'primary'}`} disabled={pending || !acknowledged} onClick={() => void execute()}>{pending ? '正在执行…' : `确认${actionLabels[preview.action]}`}</button> : modal === 'add' ? <button className="button primary" disabled={pending || !newRepoPath.trim()} onClick={() => void run(async () => { const result = await api<{ repo: Repo }>('/api/repos', 'POST', { path: newRepoPath.trim() }); const list = await api<{ repos: Repo[] }>('/api/repos'); setRepos(list.repos); setRepoId(result.repo.id); setModal(null); setNewRepoPath(''); notify(result.repo.managed ? '已显示仓库，管理模式已启用' : '已添加仓库，默认只读浏览'); })}>{pending ? '正在添加…' : '添加并查看'}</button> : modal === 'create' ? <button className="button primary" disabled={pending || !createForm.start.trim() || !createForm.branch.trim() || !createForm.path.trim()} onClick={() => void requestPreview({ action: 'create', repoId, start: createForm.start.trim(), branch: createForm.branch.trim(), path: createForm.path.trim() })}>{pending ? '正在检查…' : '预览创建详情'}<Icon name="arrow" size={15}/></button> : modal === 'manage' ? <button className="button primary" disabled={pending || (!repo?.managed && !acknowledged)} onClick={() => void run(async () => { const result = await api<{ repo: Repo }>(`/api/repos/${encodeURIComponent(repoId)}`, 'PATCH', { managed: !repo?.managed }); setRepos(old => old.map(r => r.id === repoId ? result.repo : r)); await refresh(); setModal(null); notify(result.repo.managed ? '已启用管理；每次写操作仍需确认' : '已切换为只读浏览'); })}>{pending ? '正在保存…' : repo?.managed ? '切换为只读' : '确认启用管理'}</button> : modal === 'forget' ? <button className="button primary" disabled={pending} onClick={() => void run(async () => { await api(`/api/repos/${encodeURIComponent(repoId)}`, 'DELETE'); const remaining = repos.filter(r => r.id !== repoId); setRepos(remaining); setRepoId(remaining[0]?.id || ''); setSnapshot(null); setSelectedId(null); setNodes([]); setModal(null); notify('已从列表取消显示，磁盘文件未删除'); })}>仅取消显示</button> : modal === 'quit' ? <button className="button primary" disabled={pending} onClick={() => void run(async () => { await api('/api/quit', 'POST', {}); setStopped(true); })}>{pending ? '正在退出…' : '退出本程序'}</button> : null}</div></section></div>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App/>);
