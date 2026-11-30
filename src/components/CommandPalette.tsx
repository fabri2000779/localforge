/** Global Ctrl+K / Cmd+K Command Palette for jumping to servers, running quick actions, and switching nodes. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search,
  Server,
  Play,
  Square,
  Plus,
  Cloud,
  Gamepad2,
  Settings,
  Home,
  ArrowRight,
} from 'lucide-react';
import { useServerStore } from '../stores/serverStore';
import { useNodesStore } from '../stores/nodesStore';
import { useCanAct, useDisplayedServers } from '../utils/subUser';

interface PaletteItem {
  id: string;
  group: 'Servers' | 'Quick actions' | 'Nodes' | 'Navigate';
  title: string;
  subtitle?: string;
  icon: React.ReactNode;
  keywords: string;
  run: () => void;
}

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const navigate = useNavigate();
  const servers = useDisplayedServers();
  const { startServer, stopServer } = useServerStore();
  const { nodes, activeNodeId, setActiveNode } = useNodesStore();
  const canOperate = useCanAct('server.start');
  const canCreate = useCanAct('server.create');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((prev) => {
          const next = !prev;
          if (next) {
            setQuery('');
            setActiveIdx(0);
          }
          return next;
        });
      } else if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    const onOpenEvt = () => {
      setQuery('');
      setActiveIdx(0);
      setOpen(true);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('localforge:open-palette', onOpenEvt);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('localforge:open-palette', onOpenEvt);
    };
  }, []);

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = [];

    for (const s of servers) {
      out.push({
        id: `open:${s.id}`,
        group: 'Servers',
        title: s.name,
        subtitle: `${s.game_type} · :${s.port} · ${s.status}`,
        icon: <Server size={15} className={s.status === 'running' ? 'text-emerald-400' : 'text-slate-400'} />,
        keywords: `${s.name} ${s.game_type} ${s.id} ${s.status} ${s.port}`,
        run: () => navigate(`/servers/${s.id}`),
      });
      if (canOperate && s.status === 'running') {
        out.push({
          id: `stop:${s.id}`,
          group: 'Quick actions',
          title: `Stop ${s.name}`,
          subtitle: `Gracefully stop :${s.port}`,
          icon: <Square size={14} className="text-amber-400" />,
          keywords: `stop shutdown ${s.name} ${s.game_type}`,
          run: () => void stopServer(s.id),
        });
      } else if (canOperate && (s.status === 'stopped' || s.status === 'crashed' || s.status === 'error')) {
        out.push({
          id: `start:${s.id}`,
          group: 'Quick actions',
          title: `${s.status === 'crashed' ? 'Restart' : 'Start'} ${s.name}`,
          subtitle: `Boot server on :${s.port}`,
          icon: <Play size={14} className="text-emerald-400" />,
          keywords: `start boot restart ${s.name} ${s.game_type}`,
          run: () => void startServer(s.id),
        });
      }
    }

    if (canCreate) {
      out.push({
        id: 'action:create',
        group: 'Quick actions',
        title: 'Create New Server',
        subtitle: 'Spin up a new game server container',
        icon: <Plus size={15} className="text-orange-400" />,
        keywords: 'create new server add game',
        run: () => navigate('/servers/create'),
      });
    }

    for (const n of nodes) {
      if (n.id === activeNodeId) continue;
      out.push({
        id: `node:${n.id}`,
        group: 'Nodes',
        title: `Switch to ${n.label}`,
        subtitle: n.kind.kind === 'remote' ? n.kind.url : 'Local Docker',
        icon: <Cloud size={15} className="text-sky-400" />,
        keywords: `node switch machine vps ${n.label}`,
        run: () => setActiveNode(n.id),
      });
    }

    out.push(
      {
        id: 'nav:home',
        group: 'Navigate',
        title: 'Dashboard',
        icon: <Home size={15} className="text-slate-400" />,
        keywords: 'dashboard home overview',
        run: () => navigate('/'),
      },
      {
        id: 'nav:servers',
        group: 'Navigate',
        title: 'My Servers',
        icon: <Server size={15} className="text-slate-400" />,
        keywords: 'servers list fleet',
        run: () => navigate('/servers'),
      },
      {
        id: 'nav:games',
        group: 'Navigate',
        title: 'Game Templates',
        icon: <Gamepad2 size={15} className="text-slate-400" />,
        keywords: 'games templates custom community',
        run: () => navigate('/games'),
      },
      {
        id: 'nav:nodes',
        group: 'Navigate',
        title: 'Nodes & VPS Agents',
        icon: <Cloud size={15} className="text-slate-400" />,
        keywords: 'nodes vps agent remote pair',
        run: () => navigate('/nodes'),
      },
      {
        id: 'nav:settings',
        group: 'Navigate',
        title: 'Settings',
        icon: <Settings size={15} className="text-slate-400" />,
        keywords: 'settings account cloud backups webhooks team',
        run: () => navigate('/settings'),
      },
    );

    return out;
  }, [servers, nodes, activeNodeId, canOperate, canCreate, navigate, startServer, stopServer, setActiveNode]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items.slice(0, 12);
    const terms = q.split(/\s+/);
    return items
      .filter((it) => {
        const hay = `${it.title} ${it.subtitle ?? ''} ${it.keywords}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      })
      .slice(0, 14);
  }, [items, query]);

  if (!open) return null;

  const clampedIdx = Math.min(activeIdx, Math.max(0, filtered.length - 1));

  function execute(item: PaletteItem | undefined) {
    if (!item) return;
    setOpen(false);
    item.run();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh] bg-black/65 backdrop-blur-sm p-4"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-slate-700/80 bg-[#0d121d] shadow-2xl overflow-hidden animate-fade-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-slate-800">
          <Search size={16} className="text-slate-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIdx((i) => Math.min(i + 1, Math.max(0, filtered.length - 1)));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx((i) => Math.max(i - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                execute(filtered[clampedIdx]);
              } else if (e.key === 'Escape') {
                setOpen(false);
              }
            }}
            placeholder="Jump to server, action, or node…"
            className="flex-1 bg-transparent text-sm text-slate-100 placeholder-slate-500 outline-none"
          />
          <kbd className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700">
            ESC
          </kbd>
        </div>

        <div className="max-h-[380px] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-sm text-slate-500">
              No matching servers, nodes, or commands.
            </div>
          ) : (
            filtered.map((item, idx) => {
              const selected = idx === clampedIdx;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => execute(item)}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition-colors ${
                    selected ? 'bg-orange-500/15 text-white' : 'text-slate-300 hover:bg-slate-800/60'
                  }`}
                >
                  <div className="w-7 h-7 rounded-lg bg-slate-800/80 flex items-center justify-center shrink-0">
                    {item.icon}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium truncate">{item.title}</div>
                    {item.subtitle && (
                      <div className="text-xs text-slate-500 truncate">{item.subtitle}</div>
                    )}
                  </div>
                  <span className="text-[10.5px] uppercase tracking-wider text-slate-500 shrink-0">
                    {item.group}
                  </span>
                  {selected && <ArrowRight size={13} className="text-orange-300 shrink-0" />}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
