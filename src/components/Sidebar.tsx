import { NavLink } from 'react-router-dom';
import {
  Home,
  Server,
  Plus,
  Settings,
  Activity,
  Gamepad2,
  Cloud,
  Search,
} from 'lucide-react';
import { useDockerStore } from '../stores/dockerStore';
import { useGamesStore } from '../stores/gamesStore';
import { useNodesStore } from '../stores/nodesStore';
import { useDisplayedServers } from '../utils/subUser';
import { NodeSelector } from './NodeSelector';

function navClass({ isActive }: { isActive: boolean }) {
  return `sidebar-item ${isActive ? 'active' : ''}`;
}

export function Sidebar() {
  const displayedServers = useDisplayedServers();
  const serverCount = displayedServers.length;
  const runningCount = displayedServers.filter((server) => server.status === 'running').length;
  const dockerRunning = useDockerStore((s) => s.status?.running);
  const dockerVersion = useDockerStore((s) => s.info?.version);
  const customGamesCount = useGamesStore((s) => s.games.filter((game) => game.is_custom).length);
  const remoteCount = useNodesStore((s) => s.nodes.filter((node) => node.kind.kind === 'remote').length);
  const activeNode = useNodesStore((s) => s.nodes.find((n) => n.id === s.activeNodeId));

  return (
    <aside className="app-sidebar">
      {/* Active node selector — has its own "Active node" label inside */}
      <div className="px-3 pt-4 pb-3 border-b border-[var(--color-border)] space-y-2">
        <NodeSelector />
        <button
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent('localforge:open-palette'))}
          className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-slate-400 hover:text-slate-200 bg-slate-900/60 hover:bg-slate-800/80 border border-slate-800 transition-colors"
          title="Quick jump (Ctrl+K)"
        >
          <Search size={13} className="shrink-0 text-slate-500" />
          <span className="flex-1 text-left">Quick jump…</span>
          <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700/80">
            Ctrl K
          </kbd>
        </button>
      </div>

      {/* Navigation */}
      <nav className="sidebar-nav">
        <div className="sidebar-section-label !mt-1">Workspace</div>

        <NavLink to="/" end className={navClass}>
          <Home size={16} strokeWidth={2} className="shrink-0" />
          <span className="flex-1">Dashboard</span>
        </NavLink>

        <NavLink to="/servers" className={navClass}>
          <Server size={16} strokeWidth={2} className="shrink-0" />
          <span className="flex-1">My Servers</span>
          {serverCount > 0 && (
            <span className="sidebar-badge">{serverCount}</span>
          )}
        </NavLink>

        <NavLink to="/servers/create" className={navClass}>
          <Plus size={16} strokeWidth={2} className="shrink-0" />
          <span className="flex-1">Create Server</span>
        </NavLink>

        <div className="sidebar-section-label">Library</div>

        <NavLink to="/games" className={navClass}>
          <Gamepad2 size={16} strokeWidth={2} className="shrink-0" />
          <span className="flex-1">Game Templates</span>
          {customGamesCount > 0 && (
            <span className="sidebar-badge sidebar-badge-accent">
              +{customGamesCount}
            </span>
          )}
        </NavLink>

        <NavLink to="/nodes" className={navClass}>
          <Cloud size={16} strokeWidth={2} className="shrink-0" />
          <span className="flex-1">Nodes</span>
          {remoteCount > 0 && (
            <span className="sidebar-badge sidebar-badge-purple">
              +{remoteCount}
            </span>
          )}
        </NavLink>

        <div className="sidebar-section-label">System</div>

        <NavLink to="/settings" className={navClass}>
          <Settings size={16} strokeWidth={2} className="shrink-0" />
          <span className="flex-1">Settings</span>
        </NavLink>
      </nav>

      {/* Status Footer */}
      <div className="sidebar-footer">
        <div className="flex items-center gap-2">
          <span
            className={`status-dot ${
              dockerRunning ? 'status-running' : 'status-error'
            }`}
          />
          <span className="text-[11.5px] font-medium text-slate-300 truncate">
            {dockerRunning ? `${activeNode?.label ?? 'Docker'} online` : 'Node offline'}
          </span>
        </div>
        {runningCount > 0 && (
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
            <Activity size={11} className="text-emerald-400" />
            {runningCount} server{runningCount !== 1 ? 's' : ''} running
          </div>
        )}
        {dockerVersion != null && (
          <div className="text-[10.5px] text-slate-600 font-mono tracking-tight">
            Docker {dockerVersion}
          </div>
        )}
      </div>
    </aside>
  );
}
