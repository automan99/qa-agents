import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { ArrowUp, Check, ChevronDown, Folder, FolderOpen, X } from 'lucide-react';
import {
  activateWorkspace,
  addWorkspace,
  browseDirectories,
  getWorkspaces,
} from '../api/endpoints';
import type { WorkspaceListView } from '../api/types';
import { Button } from '../ui/Button';
import { Spinner } from '../ui/Spinner';

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '操作失败，请重试';
}

function useWorkspaceSwitch(): (state: WorkspaceListView) => void {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return (state: WorkspaceListView) => {
    queryClient.setQueryData(['workspaces'], state);
    queryClient.removeQueries({
      predicate: (query) => query.queryKey[0] !== 'workspaces',
    });
    navigate('/workbench');
  };
}

interface AddWorkspaceDialogProps {
  open: boolean;
  onClose: () => void;
  onAdded: (state: WorkspaceListView) => void;
}

function AddWorkspaceDialog({
  open,
  onClose,
  onAdded,
}: AddWorkspaceDialogProps) {
  const [pathInput, setPathInput] = useState('');
  const [browsePath, setBrowsePath] = useState('');
  const [pending, setPending] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const listing = useQuery({
    queryKey: ['dirs', browsePath],
    queryFn: () => browseDirectories(browsePath),
    enabled: open,
    retry: false,
  });

  useEffect(() => {
    if (!open) {
      return;
    }
    setPathInput('');
    setBrowsePath('');
    setSubmitError(null);
    setPending(false);
  }, [open]);

  useEffect(() => {
    if (listing.data) {
      setPathInput(listing.data.path);
    }
  }, [listing.data]);

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const current = listing.data ?? null;
  const listingError = listing.isError ? errorMessage(listing.error) : null;

  function go(path: string) {
    if (!path) {
      return;
    }
    setBrowsePath(path);
    setPathInput(path);
  }

  async function confirm() {
    if (!current || pending) {
      return;
    }
    setPending(true);
    setSubmitError(null);
    try {
      onAdded(await addWorkspace(current.path));
    } catch (error) {
      setSubmitError(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center px-4">
      <button
        type="button"
        aria-label="关闭打开工作区"
        onClick={onClose}
        className="absolute inset-0 bg-black/40 backdrop-blur-[2px]"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="打开工作区"
        className="relative flex max-h-[80vh] w-[min(560px,92vw)] flex-col rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow)]"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-[-0.01em]">
              打开工作区
            </h2>
            <p className="mt-1 text-[11.5px] text-[var(--text-muted)]">
              选择一个仓库目录，打开该工作区。
            </p>
          </div>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
          >
            <X aria-hidden="true" size={16} strokeWidth={1.7} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 px-5 py-4">
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              go(pathInput.trim());
            }}
          >
            <input
              aria-label="目录路径"
              value={pathInput}
              onChange={(event) => setPathInput(event.target.value)}
              placeholder="输入绝对路径，留空从主目录开始"
              spellCheck={false}
              className="h-9 min-w-0 flex-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-3 font-mono text-[12px] outline-none focus:border-[var(--accent)]"
            />
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              disabled={!pathInput.trim()}
            >
              前往
            </Button>
          </form>

          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={!current?.parent}
              onClick={() => {
                if (current?.parent) {
                  go(current.parent);
                }
              }}
            >
              <ArrowUp aria-hidden="true" size={14} strokeWidth={1.8} />
              上一级
            </Button>
            <span className="min-w-0 truncate font-mono text-[11px] text-[var(--text-muted)]">
              {current?.path ?? '—'}
            </span>
          </div>

          <div className="min-h-[180px] overflow-y-auto rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] p-1.5">
            {listing.isPending ? (
              <div className="grid h-[160px] place-items-center">
                <Spinner label="加载目录" />
              </div>
            ) : listingError ? (
              <p
                role="alert"
                className="px-2.5 py-2 text-[12px] text-[var(--danger)]"
              >
                {listingError}
              </p>
            ) : current && current.entries.length === 0 ? (
              <p className="px-2.5 py-2 text-[12px] text-[var(--text-muted)]">
                没有子目录
              </p>
            ) : (
              <ul aria-label="子目录" className="flex flex-col gap-0.5">
                {current?.entries.map((entry) => (
                  <li key={entry.path}>
                    <button
                      type="button"
                      onClick={() => go(entry.path)}
                      className="flex w-full items-center gap-2 rounded-[var(--radius)] px-2.5 py-2 text-left text-[12.5px] transition-colors hover:bg-[var(--surface-muted)]"
                    >
                      <Folder
                        aria-hidden="true"
                        size={14}
                        strokeWidth={1.7}
                        className="shrink-0 text-[var(--text-muted)]"
                      />
                      <span className="truncate">{entry.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-[var(--border)] px-5 py-3.5">
          <div className="min-w-0">
            {submitError ? (
              <p
                role="alert"
                className="truncate text-[11.5px] text-[var(--danger)]"
              >
                {submitError}
              </p>
            ) : (
              <p className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                {current?.path ?? '—'}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button size="sm" variant="ghost" onClick={onClose}>
              取消
            </Button>
            <Button
              size="sm"
              onClick={() => void confirm()}
              disabled={!current || pending || listing.isError}
            >
              打开此目录
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function WorkspaceSwitcher() {
  const query = useQuery({
    queryKey: ['workspaces'],
    queryFn: getWorkspaces,
  });
  const applySwitch = useWorkspaceSwitch();
  const [open, setOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const items = query.data?.items ?? [];
  const activeId = query.data?.activeId ?? null;
  const active = items.find((item) => item.id === activeId) ?? null;

  async function choose(id: string) {
    if (pending) {
      return;
    }
    setPending(true);
    setError(null);
    try {
      const state = await activateWorkspace(id);
      setOpen(false);
      applySwitch(state);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="relative px-1 pb-4">
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={
            active ? `切换工作区，当前 ${active.name}` : '切换工作区'
          }
          onClick={() => setOpen((value) => !value)}
          className="flex h-[34px] min-w-0 flex-1 items-center gap-2 rounded-[9px] border border-transparent px-2 text-left transition-colors hover:bg-[var(--surface-muted)]"
        >
          <span
            aria-hidden="true"
            className="grid h-5 w-5 shrink-0 place-items-center rounded-[6px] bg-[var(--accent-soft)] text-[10px] font-semibold text-[var(--accent-ink)]"
          >
            {active ? active.name.slice(0, 1).toUpperCase() : '—'}
          </span>
          <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
            {active?.name ?? '工作区'}
          </span>
          <ChevronDown
            aria-hidden="true"
            size={13}
            strokeWidth={1.8}
            className="shrink-0 text-[var(--text-muted)]"
          />
        </button>
        <button
          type="button"
          aria-label="打开工作区"
          onClick={() => setAddOpen(true)}
          className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-[8px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
        >
          <FolderOpen aria-hidden="true" size={15} strokeWidth={1.8} />
        </button>
      </div>

      {open ? (
        <ul
          role="menu"
          aria-label="工作区列表"
          className="absolute left-1 right-1 top-[calc(100%-10px)] z-30 overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-1 shadow-[var(--shadow)]"
        >
          {items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                role="menuitem"
                aria-current={item.id === activeId ? 'true' : undefined}
                disabled={pending}
                onClick={() => void choose(item.id)}
                className="flex w-full items-start gap-2 rounded-[7px] px-2 py-1.5 text-left transition-colors hover:bg-[var(--surface-muted)] disabled:opacity-60"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] font-medium">
                    {item.name}
                  </span>
                  <span className="block truncate font-mono text-[10px] text-[var(--text-faint)]">
                    {item.productRoot}
                  </span>
                </span>
                {item.id === activeId ? (
                  <Check
                    aria-hidden="true"
                    size={13}
                    strokeWidth={2}
                    className="mt-0.5 shrink-0 text-[var(--accent)]"
                  />
                ) : null}
              </button>
            </li>
          ))}
          {items.length === 0 ? (
            <li className="px-2.5 py-2 text-[11.5px] text-[var(--text-muted)]">
              还没有工作区
            </li>
          ) : null}
        </ul>
      ) : null}

      {error ? (
        <p role="alert" className="mt-1 px-2 text-[11px] text-[var(--danger)]">
          {error}
        </p>
      ) : null}

      <AddWorkspaceDialog
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onAdded={(state) => {
          setAddOpen(false);
          setOpen(false);
          applySwitch(state);
        }}
      />
    </div>
  );
}
