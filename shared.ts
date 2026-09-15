export interface Repo { id: string; path: string; commonDir: string; name: string; managed: boolean; base: string | null; }
export interface FileChange { path: string; originalPath?: string; index: string; working: string; untracked: boolean; }
export interface Worktree { id: string; path: string; branch: string | null; head: string; main: boolean; locked: boolean; missing: boolean; readOnly: boolean; owner: 'desk' | 'external'; error?: string; staged: number; unstaged: number; untracked: number; ahead: number | null; behind: number | null; files: FileChange[]; fingerprint: string; }
export interface Snapshot { repo: Repo; worktrees: Worktree[]; branches: string[]; updatedAt: string; }
export interface DiffResult { text: string; warning?: string; binary?: boolean; truncated?: boolean; }
export type Action = 'create' | 'stage' | 'commit' | 'merge' | 'remove';
export interface ActionInput { action: Action; repoId: string; worktreeId?: string; sourceId?: string; targetId?: string; start?: string; branch?: string; path?: string; files?: string[]; message?: string; identity?: { name: string; email: string }; }
export interface Preview { token: string; action: Action; title: string; details: string[]; warnings: string[]; files?: string[]; expiresAt: string; }
export interface OperationResult { ok: boolean; message: string; exitCode: number; }
export interface Layout { positions: Record<string, { x: number; y: number }>; names: Record<string, string>; viewport?: { x: number; y: number; zoom: number }; }
