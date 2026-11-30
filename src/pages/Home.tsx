import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Plus,
  Server,
  Play,
  Square,
  Cloud,
  Wifi,
  ArrowRight,
  Sparkles,
  Activity,
  AlertTriangle,
  Terminal,
  RotateCcw,
} from 'lucide-react';
import { useServerStore } from '../stores/serverStore';
import { useGamesStore } from '../stores/gamesStore';
import { useNodesStore } from '../stores/nodesStore';
import { useCanAct, useDisplayedServers, useIsSubUser } from '../utils/subUser';
import { ServerCard } from '../components/ServerCard';
import { GameIcon } from '../components/GameIcon';

export function Home() {
  const navigate = useNavigate();
  const servers = useDisplayedServers();
  const isSubUser = useIsSubUser();
  const canCreate = useCanAct('server.create');
  const canOperate = useCanAct('server.start');
  const { startServer, isLoading } = useServerStore();
  const { games } = useGamesStore();
  const { nodes, activeNodeId, clusterSummary, fetchNodes, fetchClusterSummary } =
    useNodesStore();

  const activeNode = nodes.find((n) => n.id === activeNodeId);
  const runningServers = servers.filter((s) => s.status === 'running');
  const stoppedServers = servers.filter((s) => s.status === 'stopped');
  const attentionServers = servers.filter((s) => s.status === 'crashed' || s.status === 'error');
  const remoteNodes = nodes.filter((n) => n.kind.kind === 'remote');

  useEffect(() => {
    fetchNodes();
    fetchClusterSummary();
    const interval = setInterval(fetchClusterSummary, 10_000);
    return () => clearInterval(interval);
  }, [fetchNodes, fetchClusterSummary]);

  return (
    <div className="animate-fade-in">
      {/* Hero — taller, more prominent. Title block on the left, CTA on
          the right, vertically centred so the eye lands on the heading. */}
      <header className="hero">
        <div className="hero-text">
          <div className="eyebrow mb-2.5 flex items-center gap-1.5">
            <Sparkles size={11} className="text-orange-400" />
            Dashboard
          </div>
          <h1 className="hero-title">Welcome to LocalForge</h1>
          <p className="hero-subtitle">
            Spin up, manage and observe your game servers — locally or across
            remote nodes — without leaving the desktop.
          </p>
        </div>
        {canCreate && (
          <button
            onClick={() => navigate('/servers/create')}
            className="btn btn-primary hero-cta"
          >
            <Plus size={16} strokeWidth={2.2} />
            New server
          </button>
        )}
      </header>

      {/* Needs Attention — crashed or errored servers surfaced immediately */}
      {attentionServers.length > 0 && (
        <section className="mb-8">
          <div className="section-header">
            <div className="section-title text-rose-300">
              <AlertTriangle size={14} className="text-rose-400" />
              Needs attention ({attentionServers.length})
            </div>
          </div>
          <div className="space-y-2.5">
            {attentionServers.map((s) => (
              <div
                key={s.id}
                className="card border-rose-500/30 bg-rose-950/15 flex items-center justify-between gap-4 flex-wrap"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="status-dot status-error" />
                    <span className="font-semibold text-slate-100 truncate">{s.name}</span>
                    <span className="text-[10.5px] uppercase tracking-wider font-semibold px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300">
                      {s.status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mt-1">
                    Exited unexpectedly on port :{s.port}. Inspect console logs or restart it.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => navigate(`/servers/${s.id}`)}
                    className="btn btn-secondary btn-sm"
                  >
                    <Terminal size={13} /> Console
                  </button>
                  {canOperate && (
                    <button
                      onClick={() => void startServer(s.id)}
                      disabled={isLoading}
                      className="btn btn-success btn-sm"
                    >
                      <RotateCcw size={13} /> Restart
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Overview — three stats wrapped in their own section so they
          read as a unit, not as three loose floating cards. */}
      <section className="mb-10">
        <div className="section-header">
          <div className="section-title">
            <Activity size={14} className="text-orange-400" />
            Overview
          </div>
          <span className="text-[11px] text-slate-500 font-medium">
            {isSubUser ? 'Shared workspace' : (activeNode?.label ?? 'Local Docker')}
          </span>
        </div>
        <div className="overview-grid">
          <StatCard
            label="Total servers"
            value={servers.length}
            icon={<Server size={20} className="text-orange-300" />}
            accent="blue"
          />
          <StatCard
            label="Running"
            value={runningServers.length}
            icon={<Play size={20} className="text-emerald-300" />}
            accent="emerald"
          />
          <StatCard
            label="Stopped"
            value={stoppedServers.length}
            icon={<Square size={20} className="text-slate-400" />}
            accent="slate"
          />
        </div>
      </section>

      {/* Cluster overview — only meaningful once a remote agent is paired */}
      {remoteNodes.length > 0 && clusterSummary && (
        <section className="card card-elevated mb-10">
          <div className="section-header !mb-5">
            <div className="section-title">
              <Cloud size={15} className="text-sky-400" />
              Across all nodes
            </div>
            <button
              onClick={() => navigate('/nodes')}
              className="text-[11.5px] text-slate-500 hover:text-slate-200 flex items-center gap-1 transition-colors"
            >
              Manage nodes
              <ArrowRight size={11} />
            </button>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-5">
            <ClusterStat
              label="Nodes online"
              value={`${clusterSummary.online_nodes}/${clusterSummary.total_nodes}`}
              icon={<Wifi size={13} className="text-emerald-400" />}
            />
            <ClusterStat
              label="Containers running"
              value={clusterSummary.containers_running.toString()}
              icon={<Play size={13} className="text-emerald-400" />}
            />
            <ClusterStat
              label="Containers total"
              value={clusterSummary.containers_total.toString()}
              icon={<Server size={13} className="text-orange-400" />}
            />
            <ClusterStat
              label="Images"
              value={clusterSummary.images.toString()}
              icon={<Square size={13} className="text-slate-400" />}
            />
          </div>
        </section>
      )}

      {/* Running Servers */}
      {runningServers.length > 0 && (
        <section className="mb-10">
          <div className="section-header">
            <div className="section-title">
              <span className="status-dot status-running" />
              Running servers
            </div>
            {runningServers.length > 2 && (
              <button
                onClick={() => navigate('/servers')}
                className="text-[11.5px] text-slate-500 hover:text-slate-200 flex items-center gap-1 transition-colors"
              >
                View all
                <ArrowRight size={11} />
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {runningServers.map((server) => (
              <ServerCard key={server.id} server={server} />
            ))}
          </div>
        </section>
      )}

      {/* Empty state */}
      {servers.length === 0 && (
        <section className="mb-10">
          <div className="card card-elevated text-center py-14 px-6 flex flex-col items-center">
            <div
              className="w-14 h-14 rounded-2xl flex items-center justify-center mb-5"
              style={{
                background:
                  'linear-gradient(135deg, rgba(249,115,22,0.18), rgba(56,189,248,0.18))',
                boxShadow:
                  '0 0 0 1px rgba(249, 115, 22, 0.18), 0 14px 30px -10px rgba(249,115,22,0.35)',
              }}
            >
              <Server size={24} className="text-orange-200" />
            </div>
            <h2 className="text-lg font-semibold text-slate-100 mb-1.5">
              No servers yet
            </h2>
            <p className="text-sm text-slate-400 mb-6 max-w-sm">
              Choose a game template below to spin up your first server. Most
              games are ready to play in under a minute.
            </p>
            <button
              onClick={() => navigate('/servers/create')}
              className="btn btn-primary"
            >
              <Plus size={16} strokeWidth={2.2} />
              Create your first server
            </button>
          </div>
        </section>
      )}

      {/* Available Games */}
      <section>
        <div className="section-header">
          <div className="section-title">Supported games</div>
          <span className="text-[11.5px] text-slate-500">
            {games.length} templates
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {games.map((game) => (
            <button
              key={game.game_type}
              onClick={() =>
                navigate('/servers/create', {
                  state: { gameType: game.game_type },
                })
              }
              className="game-tile group"
            >
              <GameIcon
                icon={game.icon}
                logoUrl={game.logo_url}
                name={game.name}
                size="lg"
                className="mb-3"
              />
              <h3 className="font-semibold text-[13.5px] leading-tight text-slate-100">
                {game.name}
              </h3>
              <p className="text-[11.5px] text-slate-500 mt-1.5 line-clamp-2 leading-snug">
                {game.description}
              </p>
              <span className="game-tile-cta">
                Create
                <ArrowRight size={11} />
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

function StatCard({
  label,
  value,
  icon,
  accent,
}: {
  label: string;
  value: number;
  icon: React.ReactNode;
  accent: 'blue' | 'emerald' | 'slate';
}) {
  return (
    <div className={`stat-card stat-card-${accent}`}>
      <div className="stat-icon-large">{icon}</div>
      <div className="flex-1 min-w-0">
        <div className="stat-value-large tabular-nums">{value}</div>
        <div className="stat-label">{label}</div>
      </div>
    </div>
  );
}

function ClusterStat({
  label,
  value,
  icon,
}: {
  label: string;
  value: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3">
      <div className="w-8 h-8 rounded-lg bg-slate-800/70 inline-flex items-center justify-center shrink-0">
        {icon}
      </div>
      <div className="min-w-0">
        <div className="text-base font-semibold text-slate-100 tabular-nums leading-tight">
          {value}
        </div>
        <div className="text-[10.5px] uppercase tracking-wider text-slate-500 font-medium mt-0.5">
          {label}
        </div>
      </div>
    </div>
  );
}
