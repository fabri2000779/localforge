import { useEffect, useState, useRef, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  ArrowLeft, Play, Square, Trash2, RefreshCw, Send, Folder,
  Cpu, HardDrive, Terminal, Settings, RotateCcw, Copy,
  Clock, Network, FolderOpen, Check, Save, Globe, Wifi, ExternalLink, Key, Archive, Activity, Users, QrCode, X,
  Search, Package, Moon, FileText, Plus
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { appAlert, appConfirm, appPrompt } from '../stores/dialogStore';
import { useServerStore } from '../stores/serverStore';
import { useGamesStore } from '../stores/gamesStore';
import { useNodesStore } from '../stores/nodesStore';
import { useCanAct, useDisplayedServers, useIsSubUser } from '../utils/subUser';
import { findGameConfig } from '../utils/gameTypes';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-shell';
import {
  ConsoleOutput,
  classifyLogLevel,
  stripAnsi,
  type ConsoleEntry,
} from '../components/ConsoleOutput';
import { DeleteConfirmDialog } from '../components/DeleteConfirmDialog';
import { GameIcon } from '../components/GameIcon';
import { FileManager } from '../components/FileManager';
import { BackupsPanel } from '../components/BackupsPanel';
import { SchedulesPanel } from '../components/SchedulesPanel';
import { MetricsPanel } from '../components/MetricsPanel';
import { PlayersPanel } from '../components/PlayersPanel';
import { ModsPanel } from '../components/ModsPanel';
import { PublicStatusSection } from '../components/PublicStatusSection';
import { useEscapeClose } from '../hooks/useEscapeClose';
import { describeError } from '../utils/errors';

type TabType = 'console' | 'files' | 'mods' | 'network' | 'players' | 'backups' | 'schedules' | 'metrics' | 'settings';

/** Games whose live roster + moderation + optional idle auto-stop the backend currently adapts. */
const PLAYER_ADMIN_GAMES = new Set(['minecraft-java']);
const MODRINTH_GAMES = new Set(['minecraft-java']);

/** Cap for the in-memory console buffer (mirrors serverStore). */
const MAX_CONSOLE_LINES = 2000;

/** Session-wide public IP cache so navigating between servers doesn't re-hit api.ipify.org. */
let cachedPublicIp: string | null = null;
let publicIpPromise: Promise<string> | null = null;

function fetchCachedPublicIp(): Promise<string> {
  if (cachedPublicIp !== null) return Promise.resolve(cachedPublicIp);
  if (!publicIpPromise) {
    publicIpPromise = fetch('https://api.ipify.org?format=json')
      .then((res) => res.json())
      .then((data: { ip?: string }) => {
        cachedPublicIp = data.ip ?? '';
        return cachedPublicIp;
      })
      .catch(() => {
        publicIpPromise = null;
        return '';
      });
  }
  return publicIpPromise;
}

const DEFAULT_MC_MACROS = ['list', 'save-all', 'whitelist reload', 'time set day'];
const DEFAULT_GENERIC_MACROS = ['help', 'status'];

function loadMacros(gameType: string): string[] {
  try {
    const raw = localStorage.getItem(`lf_console_macros:${gameType}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.every((x) => typeof x === 'string')) return parsed;
    }
  } catch { /* ignore */ }
  return gameType === 'minecraft-java' ? DEFAULT_MC_MACROS : DEFAULT_GENERIC_MACROS;
}

function saveMacros(gameType: string, macros: string[]) {
  try {
    localStorage.setItem(`lf_console_macros:${gameType}`, JSON.stringify(macros));
  } catch { /* ignore */ }
}

export function ServerDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  
  // Owner → local servers; sub-user → the owner's synced servers.
  const servers = useDisplayedServers();
  const isLoading = useServerStore((s) => s.isLoading);
  const stats = useServerStore((s) => s.stats);
  const fetchServers = useServerStore((s) => s.fetchServers);
  const startStatsPolling = useServerStore((s) => s.startStatsPolling);
  const stopStatsPolling = useServerStore((s) => s.stopStatsPolling);
  const startServer = useServerStore((s) => s.startServer);
  const stopServer = useServerStore((s) => s.stopServer);
  const deleteServer = useServerStore((s) => s.deleteServer);
  const sendCommand = useServerStore((s) => s.sendCommand);
  const updateServerConfig = useServerStore((s) => s.updateServerConfig);
  const setServerIdleStop = useServerStore((s) => s.setServerIdleStop);
  const reinstallServer = useServerStore((s) => s.reinstallServer);
  const updateServerGame = useServerStore((s) => s.updateServerGame);

  // Role gating for sub-users (always true for the owner / local mode).
  const canOperate = useCanAct('server.start'); // start / stop / restart / send
  const canAdmin = useCanAct('server.delete');  // delete / reinstall / config

  const { games } = useGamesStore();
  // The node this view is scoped to, so calls hit the right machine.
  const activeNodeId = useNodesStore((s) => s.activeNodeId);
  const activeNode = useNodesStore((s) => s.nodes.find((n) => n.id === s.activeNodeId));
  // A remote agent hosts the server elsewhere: derive the host from the node URL.
  const isRemoteNode = activeNode?.kind.kind === 'remote';
  const remoteHost = (() => {
    if (activeNode?.kind.kind !== 'remote') return null;
    try { return new URL(activeNode.kind.url).hostname; } catch { return null; }
  })();
  // Sub-user mode: the server lives on the owner's machine; route console access over the relay.
  const isSubUser = useIsSubUser();

  const [activeTab, setActiveTab] = useState<TabType>('console');
  const [command, setCommand] = useState('');
  const [logs, setLogs] = useState<ConsoleEntry[]>([]);
  const [logSearch, setLogSearch] = useState('');
  const [logLevelFilter, setLogLevelFilter] = useState<'all' | 'error' | 'warn'>('all');
  const [isStreaming, setIsStreaming] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const userScrolledRef = useRef(false);
  const lastLogCountRef = useRef(0);
  const nextLogIdRef = useRef(1);
  const pendingLogsRef = useRef<string[]>([]);
  const rafIdRef = useRef<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [commandHistory, setCommandHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [uptime, setUptime] = useState<string>('');
  const [copied, setCopied] = useState<string | null>(null);
  const [editingConfig, setEditingConfig] = useState<Record<string, string>>({});
  const [isEditingConfig, setIsEditingConfig] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [configSaved, setConfigSaved] = useState(false);
  const [idleSaving, setIdleSaving] = useState(false);
  const [idleSaved, setIdleSaved] = useState(false);
  const [idleEnabledDraft, setIdleEnabledDraft] = useState<boolean | null>(null);
  const [idleMinutesDraft, setIdleMinutesDraft] = useState<number | null>(null);
  const [publicIP, setPublicIP] = useState<string>(() => cachedPublicIp ?? '');
  const [shareOpen, setShareOpen] = useState(false);
  const [oauthUrl, setOauthUrl] = useState<string | null>(null);
  const [oauthCode, setOauthCode] = useState<string | null>(null);
  const [oauthDismissed, setOauthDismissed] = useState(false);
  const [diskUsage, setDiskUsage] = useState<number>(0);

  const consoleRef = useRef<HTMLDivElement>(null);
  const consoleEndRef = useRef<HTMLDivElement>(null);
  const unlistenRef = useRef<(() => void) | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const server = servers.find((s) => s.id === id);
  const gameConfig = server ? findGameConfig(games, server.game_type) : null;
  const gameTypeKey = server?.game_type ?? 'default';
  const [macrosByGame, setMacrosByGame] = useState<Record<string, string[]>>({});
  const macros = macrosByGame[gameTypeKey] ?? loadMacros(gameTypeKey);

  const appendLines = (lines: string[], replace = false) => {
    if (replace) {
      nextLogIdRef.current = 1;
      const entries = lines.slice(-MAX_CONSOLE_LINES).map((text) => ({
        id: nextLogIdRef.current++,
        text,
      }));
      setLogs(entries);
      return;
    }
    setLogs((prev) => {
      const additions = lines.map((text) => ({
        id: nextLogIdRef.current++,
        text,
      }));
      const next = [...prev, ...additions];
      return next.length > MAX_CONSOLE_LINES ? next.slice(-MAX_CONSOLE_LINES) : next;
    });
  };

  // Fetch public IP once per session, and skip entirely on remote VPS nodes (we already know their host).
  useEffect(() => {
    if (isRemoteNode || cachedPublicIp !== null) return;
    let cancelled = false;
    void fetchCachedPublicIp().then((ip) => {
      if (!cancelled) setPublicIP(ip);
    });
    return () => {
      cancelled = true;
    };
  }, [isRemoteNode]);

  // Ctrl+F focuses the console search bar when viewing Console.
  useEffect(() => {
    if (activeTab !== 'console') return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeTab]);

  // Fetch disk usage
  useEffect(() => {
    if (!id) return;
    
    const fetchDiskUsage = async () => {
      try {
        const size = await invoke<number>('get_server_disk_usage', { serverId: id, nodeId: activeNodeId });
        setDiskUsage(size);
      } catch (e) {
        console.error('Failed to fetch disk usage:', e);
      }
    };
    
    fetchDiskUsage();
    // Refresh disk usage every 30 seconds
    const interval = setInterval(fetchDiskUsage, 30000);
    return () => clearInterval(interval);
  }, [id, activeNodeId]);

  // Main initialization effect
  useEffect(() => {
    if (!id) return;
    
    fetchServers();
    
    const fetchInitialLogs = async () => {
      // Sub-user: no historical logs over the relay; the live tail arrives via RelayLogBridge.
      if (isSubUser) return;
      try {
        const response = await invoke<{ logs: string[] }>('get_server_logs', { serverId: id, lines: 500, nodeId: activeNodeId });
        appendLines(response.logs, true);
      } catch (e) {
        console.error('[ServerDetail] Failed to fetch logs:', e);
      }
    };

    // `cancelled` guards a listen() that resolves after cleanup.
    let cancelled = false;
    const flushPendingLogs = () => {
      rafIdRef.current = null;
      if (pendingLogsRef.current.length === 0) return;
      const batch = pendingLogsRef.current;
      pendingLogsRef.current = [];
      appendLines(batch, false);
    };

    const setupStreaming = async () => {
      try {
        const unlisten = await listen<{ server_id: string; line: string }>('server-log', (event) => {
          if (event.payload.server_id === id) {
            // Batch incoming lines per animation frame so heavy startup bursts stay smooth.
            pendingLogsRef.current.push(event.payload.line);
            if (rafIdRef.current === null) {
              rafIdRef.current = requestAnimationFrame(flushPendingLogs);
            }
          }
        });
        if (cancelled) {
          unlisten();
          return;
        }

        unlistenRef.current = unlisten;
        if (isSubUser) {
          // Ask the owner's machine to stream; lines come back as local `server-log` events.
          await invoke('cloud_relay_send_cmd', {
            payload: {
              type: 'cmd',
              cmd: 'server.attach',
              target: id,
              request_id: `attach.${id}.${Date.now()}`,
            },
          });
        } else {
          await invoke('attach_server', { serverId: id, nodeId: activeNodeId });
        }
        setIsStreaming(true);
      } catch (e) {
        console.error('[ServerDetail] Streaming setup failed:', e);
      }
    };

    fetchInitialLogs();
    setupStreaming();
    startStatsPolling(id);

    return () => {
      cancelled = true;
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      pendingLogsRef.current = [];
      if (unlistenRef.current) {
        unlistenRef.current();
        unlistenRef.current = null;
      }
      if (isSubUser) {
        invoke('cloud_relay_send_cmd', {
          payload: { type: 'cmd', cmd: 'server.detach', target: id, request_id: `detach.${id}.${Date.now()}` },
        }).catch(() => {});
      } else {
        invoke('detach_server', { serverId: id, nodeId: activeNodeId }).catch(() => {});
      }
      stopStatsPolling();
    };
  }, [id, activeNodeId, isSubUser, fetchServers, startStatsPolling, stopStatsPolling]);

  // Seed the settings form from the server, but never while the user is editing: the 10 s refresh
  // replaces the server objects and re-seeding would silently discard unsaved edits.
  useEffect(() => {
    if (server?.config && !isEditingConfig) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setEditingConfig(server.config);
    }
  }, [server?.config, isEditingConfig]);

  // Uptime is measured from when we SAW the server enter 'running' (created_at is the install date);
  // unknown start (mounted onto a running server) → hidden. prevStatusRef is declared before the first
  // effect that reads it and starts undefined (the lint rule forbids seeding a ref from a prop).
  const prevStatusRef = useRef<string | undefined>(undefined);
  const startedAtRef = useRef<number | null>(null);
  useEffect(() => {
    if (server?.status !== 'running') {
      startedAtRef.current = null;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setUptime('');
      return;
    }
    if (startedAtRef.current === null) {
      // Runs before the prevStatusRef updater, so prev still holds the PRIOR status.
      if (prevStatusRef.current && prevStatusRef.current !== 'running') {
        startedAtRef.current = Date.now();
      } else {
        setUptime('');
        return;
      }
    }
    const startMs = startedAtRef.current;
    const updateUptime = () => {
      const diff = Date.now() - startMs;
      const hours = Math.floor(diff / (1000 * 60 * 60));
      const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
      const seconds = Math.floor((diff % (1000 * 60)) / 1000);

      if (hours > 0) {
        setUptime(`${hours}h ${minutes}m`);
      } else if (minutes > 0) {
        setUptime(`${minutes}m ${seconds}s`);
      } else {
        setUptime(`${seconds}s`);
      }
    };

    updateUptime();
    const interval = setInterval(updateUptime, 1000);
    return () => clearInterval(interval);
  }, [server?.status]);

  // Clear the console on any transition INTO 'stopped' (the real flow passes through 'stopping').
  useEffect(() => {
    const prev = prevStatusRef.current;
    if (prev && prev !== 'stopped' && server?.status === 'stopped') {
      setLogs([]);
      setIsStreaming(false);
      userScrolledRef.current = false;
      setAutoScroll(true);
    }
    prevStatusRef.current = server?.status;
  }, [server?.status]);

  // Auto-scroll.
  useEffect(() => {
    if (autoScroll && consoleEndRef.current && !userScrolledRef.current) {
      consoleEndRef.current.scrollIntoView({ behavior: 'instant' });
    }
    lastLogCountRef.current = logs.length;
  }, [logs.length, autoScroll]);

  // Detect OAuth URLs in logs (for Hytale and similar games)
  useEffect(() => {
    if (server?.status === 'stopped' || server?.status === 'error') {
      if (oauthUrl) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setOauthUrl(null);
        setOauthCode(null);
      }
      // Reset dismissed flag when server stops so it can show again on next start
      setOauthDismissed(false);
      return;
    }
    
    if (oauthDismissed || oauthUrl) return;
    
    const recentLogs = logs.slice(-30).reverse();
    for (const entry of recentLogs) {
      const cleanLine = stripAnsi(entry.text)
        .replace(/[\x00-\x1F]/g, '');
      
      // Hytale device-auth URL with user_code.
      const urlRegex = /https:\/\/oauth\.accounts\.hytale\.com\/oauth2\/device\/verify\?user_code=([A-Za-z0-9]+)/;
      const match = cleanLine.match(urlRegex);
      
      if (match) {
        const detectedUrl = match[0];
        const detectedCode = match[1];
        setOauthUrl(detectedUrl);
        setOauthCode(detectedCode);
        return;
      }
    }
  }, [logs, oauthUrl, oauthDismissed, server?.status]);

  const handleScroll = () => {
    if (consoleRef.current) {
      const { scrollTop, scrollHeight, clientHeight } = consoleRef.current;
      const isAtBottom = scrollHeight - scrollTop - clientHeight < 50;
      
      if (!isAtBottom && lastLogCountRef.current === logs.length) {
        userScrolledRef.current = true;
        setAutoScroll(false);
      }
      
      if (isAtBottom) {
        userScrolledRef.current = false;
        setAutoScroll(true);
      }
    }
  };

  const openFolder = async (path: string) => {
    try {
      await open(path);
    } catch (e) {
      console.error('Failed to open folder:', e);
    }
  };

  const copyToClipboard = async (text: string, key: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(key);
    setTimeout(() => setCopied(null), 2000);
  };

  const errorCount = useMemo(
    () => logs.reduce((acc, e) => acc + (classifyLogLevel(e.text) === 'error' ? 1 : 0), 0),
    [logs],
  );
  const warnCount = useMemo(
    () => logs.reduce((acc, e) => acc + (classifyLogLevel(e.text) === 'warn' ? 1 : 0), 0),
    [logs],
  );
  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    if (logLevelFilter === 'all' && !q) return logs;
    return logs.filter((e) => {
      if (logLevelFilter !== 'all' && classifyLogLevel(e.text) !== logLevelFilter) return false;
      if (q && !stripAnsi(e.text).toLowerCase().includes(q)) return false;
      return true;
    });
  }, [logs, logSearch, logLevelFilter]);

  if (!server) {
    return (
      <div className="animate-fade-in">
        <button onClick={() => navigate('/servers')} className="flex items-center gap-2 text-zinc-400 hover:text-white mb-6">
          <ArrowLeft size={20} /> Back to Servers
        </button>
        <div className="card text-center py-12">
          <div className="text-5xl mb-4">🔍</div>
          <h2 className="text-xl font-semibold mb-2">Server not found</h2>
          <p className="text-zinc-400">Loading...</p>
        </div>
      </div>
    );
  }

  const runConsoleCommand = async (rawCmd: string) => {
    const cmd = rawCmd.trim();
    if (!cmd || !canOperate) return;
    setCommandHistory((prev) => [...prev.filter((c) => c !== cmd), cmd]);
    setHistoryIndex(-1);
    appendLines([`> ${cmd}`]);
    await sendCommand(server.id, cmd);
  };

  const handleSendCommand = async () => {
    if (!command.trim() || !canOperate) return;
    const cmd = command.trim();
    setCommand('');
    await runConsoleCommand(cmd);
  };

  const handleAddMacro = async () => {
    const nextCmd = await appPrompt({
      title: 'Add quick command macro',
      message: 'Saved locally for this game type. Click a macro chip to send it immediately.',
      label: 'Console command',
      defaultValue: '',
      confirmLabel: 'Add',
    });
    const trimmed = nextCmd?.trim();
    if (!trimmed) return;
    const updated = [...macros.filter((m) => m !== trimmed), trimmed];
    saveMacros(gameTypeKey, updated);
    setMacrosByGame((prev) => ({ ...prev, [gameTypeKey]: updated }));
  };

  const handleRemoveMacro = (targetCmd: string) => {
    const updated = macros.filter((m) => m !== targetCmd);
    saveMacros(gameTypeKey, updated);
    setMacrosByGame((prev) => ({ ...prev, [gameTypeKey]: updated }));
  };

  const handleCopyDiagnosticReport = async () => {
    const safeConfig = Object.fromEntries(
      Object.entries(server.config).map(([k, v]) => [
        k,
        /pass|secret|token|key|rcon/i.test(k) ? '[REDACTED]' : v,
      ]),
    );
    const tail = logs
      .slice(-100)
      .map((e) => stripAnsi(e.text))
      .join('\n');
    const report = [
      `# LocalForge Diagnostic Report`,
      `Server: ${server.name} (${server.id})`,
      `Game: ${gameConfig?.name || server.game_type} (${server.game_type})`,
      `Status: ${server.status}`,
      `Port: ${server.port} | RAM limit: ${server.memory_mb} MB | Idle auto-stop: ${server.idle_stop_minutes ? `${server.idle_stop_minutes}m` : 'off'}`,
      `Config: ${JSON.stringify(safeConfig)}`,
      ``,
      `## Last ${Math.min(logs.length, 100)} log lines`,
      '```',
      tail || '(no logs)',
      '```',
    ].join('\n');
    await copyToClipboard(report, 'diag');
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      // Enter must respect canOperate too (the Send button already does).
      if (canOperate) handleSendCommand();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (commandHistory.length > 0) {
        const newIndex = historyIndex < commandHistory.length - 1 ? historyIndex + 1 : historyIndex;
        setHistoryIndex(newIndex);
        setCommand(commandHistory[commandHistory.length - 1 - newIndex] || '');
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIndex > 0) {
        const newIndex = historyIndex - 1;
        setHistoryIndex(newIndex);
        setCommand(commandHistory[commandHistory.length - 1 - newIndex] || '');
      } else {
        setHistoryIndex(-1);
        setCommand('');
      }
    }
  };

  const handleStart = async () => {
    setLogs([]);
    userScrolledRef.current = false;
    setAutoScroll(true);
    setOauthUrl(null);
    setOauthCode(null);
    setOauthDismissed(false); // Reset so OAuth can be detected again
    await startServer(server.id);
  };

  const handleStop = async () => {
    appendLines(['Stopping server...'], true);
    setOauthUrl(null);
    setOauthCode(null);
    await stopServer(server.id);
  };

  const handleRestart = async () => {
    appendLines(['Restarting server...'], true);
    // Only start if the stop succeeded (the store swallows its own errors).
    const stopped = await stopServer(server.id);
    if (!stopped) return;
    await startServer(server.id);
  };

  const handleDelete = async (deleteData: boolean) => {
    setShowDeleteDialog(false);
    await deleteServer(server.id, deleteData);
    navigate('/servers');
  };

  const handleRefresh = async () => {
    // Route through relay for sub-users (they can't hit the local Docker).
    if (isSubUser) return;
    try {
      const response = await invoke<{ logs: string[] }>('get_server_logs', { serverId: server.id, lines: 500, nodeId: activeNodeId });
      appendLines(response.logs, true);
      await invoke('attach_server', { serverId: server.id, nodeId: activeNodeId });
    } catch (e) {
      console.error('Refresh failed:', e);
    }
  };

  const handleClearLogs = () => {
    setLogs([]);
    userScrolledRef.current = false;
    setAutoScroll(true);
    setOauthUrl(null);
    setOauthCode(null);
    setOauthDismissed(false); // Reset so OAuth can be detected again
  };
  
  const handleSaveConfig = async () => {
    const success = await updateServerConfig(server.id, editingConfig);
    if (success) {
      setIsEditingConfig(false);
      setConfigSaved(true);
      setTimeout(() => setConfigSaved(false), 3000);
    }
  };

  const getConfigLabel = (key: string): string => {
    const labels: Record<string, string> = {
      'TYPE': 'Server Type',
      'VERSION': 'Game Version',
      'MEMORY': 'Memory Allocation',
      'MAX_PLAYERS': 'Max Players',
      'DIFFICULTY': 'Difficulty',
      'MODE': 'Game Mode',
      'MOTD': 'Server Message (MOTD)',
      'EULA': 'EULA Accepted',
      'ENABLE_RCON': 'RCON Enabled',
      'RCON_PASSWORD': 'RCON Password',
      'CREATE_CONSOLE_IN_PIPE': 'Console Pipe',
      'SERVER_NAME': 'Server Name',
      'WORLD_NAME': 'World Name',
      'SERVER_PASS': 'Password',
      'SERVER_PUBLIC': 'Public Server',
      'GAMEMODE': 'Game Mode',
      'ONLINE_MODE': 'Online Mode',
      'SPAWN_PROTECTION': 'Spawn Protection',
      'VIEW_DISTANCE': 'View Distance',
      'LEVEL_TYPE': 'Level Type',
      'SEED': 'World Seed',
    };
    return labels[key] || key.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
  };

  const isSecretConfig = (key: string): boolean => {
    return key.toLowerCase().includes('password') || key.toLowerCase().includes('secret');
  };

  const isInternalConfig = (key: string): boolean => {
    return ['EULA', 'CREATE_CONSOLE_IN_PIPE', 'ENABLE_RCON'].includes(key);
  };

  const statusColors = {
    running: { bg: 'bg-green-500/10', border: 'border-green-500/30', text: 'text-green-500', dot: 'bg-green-500' },
    stopped: { bg: 'bg-zinc-500/10', border: 'border-zinc-500/30', text: 'text-zinc-400', dot: 'bg-zinc-500' },
    starting: { bg: 'bg-yellow-500/10', border: 'border-yellow-500/30', text: 'text-yellow-500', dot: 'bg-yellow-500' },
    installing: { bg: 'bg-orange-500/10', border: 'border-orange-500/30', text: 'text-orange-500', dot: 'bg-orange-500' },
    stopping: { bg: 'bg-yellow-500/10', border: 'border-yellow-500/30', text: 'text-yellow-500', dot: 'bg-yellow-500' },
    error: { bg: 'bg-red-500/10', border: 'border-red-500/30', text: 'text-red-500', dot: 'bg-red-500' },
    crashed: { bg: 'bg-rose-500/10', border: 'border-rose-500/30', text: 'text-rose-400', dot: 'bg-rose-500' },
  };

  const formatBytes = (bytes: number): string => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  };

  const status = statusColors[server.status] || statusColors.stopped;
  // A remote agent node: connections go to the node's host, not localhost.
  const serverAddress = remoteHost
    ? `${remoteHost}:${server.port}`
    : `localhost:${server.port}`;
  const publicAddress = isRemoteNode
    ? (remoteHost ? `${remoteHost}:${server.port}` : '')
    : (publicIP ? `${publicIP}:${server.port}` : '');

  return (
    <div className="animate-fade-in">
      {/* Header with Back Button and Address */}
      <div className="flex items-center justify-between mb-5 gap-4 flex-wrap">
        <button
          onClick={() => navigate('/servers')}
          className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-slate-400 hover:text-white transition-colors"
        >
          <ArrowLeft size={14} strokeWidth={2.2} /> Back to Servers
        </button>

        {/* Connection Address */}
        <div className="flex items-center gap-2 px-3 py-1.5 bg-[var(--color-surface)] rounded-lg border border-[var(--color-border)]">
          <Network size={13} className="text-cyan-400" />
          <span className="text-[11px] uppercase tracking-wider font-semibold text-slate-500">
            Connect
          </span>
          <code className="font-mono text-[12.5px] font-medium text-slate-100">
            {serverAddress}
          </code>
          <button
            onClick={() => copyToClipboard(serverAddress, 'local')}
            className="ml-1 p-1 hover:bg-slate-700/60 rounded transition-colors"
            title="Copy address"
          >
            {copied === 'local' ? (
              <Check size={12} className="text-emerald-400" />
            ) : (
              <Copy size={12} className="text-slate-400" />
            )}
          </button>
          <button
            onClick={() => setShareOpen(true)}
            className="p-1 hover:bg-slate-700/60 rounded transition-colors"
            title="Share — QR code & link"
          >
            <QrCode size={13} className="text-slate-400" />
          </button>
        </div>
      </div>

      {shareOpen && (
        <ShareServerModal
          serverId={server.id}
          serverName={server.name}
          gameName={gameConfig?.name || server.game_type}
          serverStatus={server.status}
          localAddress={serverAddress}
          publicAddress={publicAddress}
          onCopy={(addr) => copyToClipboard(addr, 'share')}
          copied={copied === 'share'}
          onClose={() => setShareOpen(false)}
        />
      )}

      {/* Server Info Card */}
      <div className="card card-elevated mb-6">
        <div className="flex items-start gap-5 flex-wrap">
          {/* Icon & Name */}
          <div className="flex items-center gap-4 flex-1 min-w-0">
            <GameIcon
              icon={gameConfig?.icon || '🎮'}
              logoUrl={gameConfig?.logo_url}
              name={gameConfig?.name || server.game_type}
              size="xl"
            />
            <div className="min-w-0">
              <div className="eyebrow mb-1">Server</div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-100 truncate">
                {server.name}
              </h1>
              <p className="text-slate-400 text-[13px] truncate">
                {gameConfig?.name || server.game_type}
              </p>
            </div>
          </div>

          {/* Status Badge */}
          <div
            className={`px-3 py-1.5 rounded-lg ${status.bg} ${status.border} border flex items-center gap-2 shrink-0`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${status.dot} ${
                server.status === 'running' || server.status === 'starting'
                  ? 'animate-pulse'
                  : ''
              }`}
            />
            <span
              className={`text-[11px] uppercase tracking-wider font-semibold ${status.text}`}
            >
              {server.status}
            </span>
          </div>
        </div>

        {/* Stats Bar - Only when running */}
        {server.status === 'running' && stats && (
          <div className="mt-6 p-4 bg-zinc-800/50 rounded-lg">
            <div className="flex items-center gap-8">
              {/* CPU */}
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-orange-500/15 flex items-center justify-center">
                  <Cpu size={20} className="text-orange-300" />
                </div>
                <div>
                  <div className="text-xs text-zinc-500 uppercase tracking-wide">CPU</div>
                  <div className="text-lg font-semibold">{stats.cpu_percent.toFixed(1)}%</div>
                </div>
              </div>
              
              {/* Memory */}
              <div className="flex items-center gap-3 flex-1">
                <div className="w-10 h-10 rounded-lg bg-green-500/20 flex items-center justify-center">
                  <HardDrive size={20} className="text-green-400" />
                </div>
                <div className="flex-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-zinc-500 uppercase tracking-wide">Memory</span>
                    <span className="text-xs text-zinc-400">
                      {stats.memory_usage_mb.toFixed(0)} / {stats.memory_limit_mb.toFixed(0)} MB
                    </span>
                  </div>
                  <div className="mt-1 h-2 bg-zinc-700 rounded-full overflow-hidden">
                    <div 
                      className={`h-full rounded-full transition-all duration-300 ${
                        stats.memory_percent > 90 ? 'bg-red-500' : 
                        stats.memory_percent > 70 ? 'bg-yellow-500' : 'bg-green-500'
                      }`}
                      style={{ width: `${Math.min(stats.memory_percent, 100)}%` }} 
                    />
                  </div>
                </div>
                <div className="text-lg font-semibold w-16 text-right">{stats.memory_percent.toFixed(0)}%</div>
              </div>
              
              {/* Disk - always visible */}
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-cyan-500/20 flex items-center justify-center">
                  <Folder size={20} className="text-cyan-400" />
                </div>
                <div>
                  <div className="text-xs text-zinc-500 uppercase tracking-wide">Disk</div>
                  <div className="text-lg font-semibold">{formatBytes(diskUsage)}</div>
                </div>
              </div>
              
              {/* Uptime */}
              {uptime && (
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-lg bg-sky-500/20 flex items-center justify-center">
                    <Clock size={20} className="text-sky-400" />
                  </div>
                  <div>
                    <div className="text-xs text-zinc-500 uppercase tracking-wide">Uptime</div>
                    <div className="text-lg font-semibold">{uptime}</div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Disk Usage - Always visible when server is NOT running */}
        {server.status !== 'running' && (
          <div className="mt-6 p-4 bg-zinc-800/50 rounded-lg">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-cyan-500/20 flex items-center justify-center">
                <Folder size={20} className="text-cyan-400" />
              </div>
              <div>
                <div className="text-xs text-zinc-500 uppercase tracking-wide">Disk Usage</div>
                <div className="text-lg font-semibold">{formatBytes(diskUsage)}</div>
              </div>
            </div>
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex items-center gap-3 mt-6 pt-6 border-t border-zinc-800">
          {server.status === 'stopped' || server.status === 'crashed' || server.status === 'error' ? (
            // Crashed / errored servers need a way back up.
            <button onClick={handleStart} disabled={isLoading || !canOperate} className="btn btn-success">
              <Play size={18} /> {server.status === 'crashed' ? 'Restart Server' : 'Start Server'}
            </button>
          ) : server.status === 'running' ? (
            <>
              <button onClick={handleStop} disabled={isLoading || !canOperate} className="btn btn-secondary">
                <Square size={18} /> Stop
              </button>
              <button onClick={handleRestart} disabled={isLoading || !canOperate} className="btn btn-secondary">
                <RotateCcw size={18} /> Restart
              </button>
            </>
          ) : (
            <button disabled className="btn btn-secondary">
              <RefreshCw size={18} className="animate-spin" /> {server.status}...
            </button>
          )}
          
          {/* Open Folder opens a path on THIS machine; meaningless for a server on a remote agent. */}
          {!isRemoteNode && (
            <button
              onClick={() => openFolder(String(server.data_path))}
              className="btn btn-secondary"
            >
              <FolderOpen size={18} /> Open Folder
            </button>
          )}

          <button
            onClick={async () => {
              const name = await appPrompt({
                title: 'Save as template',
                message: 'Reuse this server’s setup to spin up new servers from Games.',
                label: 'Template name',
                defaultValue: `${server.name} template`,
                confirmLabel: 'Save',
              });
              if (!name || !name.trim()) return;
              try {
                await invoke('save_server_as_template', {
                  serverId: server.id,
                  templateName: name.trim(),
                  nodeId: activeNodeId,
                });
                await appAlert({ title: 'Template saved', message: 'Find it under Games to spin up new servers from it.' });
              } catch (e) {
                await appAlert({ title: 'Couldn’t save template', message: describeError(e) });
              }
            }}
            className="btn btn-secondary"
            title="Save this server's setup as a reusable template"
          >
            <Save size={18} /> Save as template
          </button>

          <div className="flex-1" />
          
          <button
            onClick={() => setShowDeleteDialog(true)}
            disabled={isLoading || server.status === 'running' || !canAdmin}
            className="btn btn-danger"
          >
            <Trash2 size={18} /> Delete
          </button>
        </div>
      </div>

      {/* Delete Confirmation Dialog */}
      <DeleteConfirmDialog
        isOpen={showDeleteDialog}
        serverName={server.name}
        dataPath={String(server.data_path)}
        onConfirm={handleDelete}
        onCancel={() => setShowDeleteDialog(false)}
      />

      {/* OAuth Authentication Popup (for Hytale etc.) */}
      {oauthUrl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => { setOauthUrl(null); setOauthDismissed(true); }} />
          <div className="relative bg-zinc-900 border border-sky-500/50 rounded-xl shadow-2xl max-w-md w-full mx-4 p-6 animate-fade-in">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-12 h-12 rounded-lg bg-sky-500/20 flex items-center justify-center">
                <Key size={24} className="text-sky-400" />
              </div>
              <div>
                <h3 className="text-lg font-semibold">Authentication Required</h3>
                <p className="text-sm text-zinc-400">Hytale needs you to log in</p>
              </div>
            </div>
            
            <p className="text-zinc-300 mb-4">
              This server requires authentication with your Hytale account. Click the button below to open the authentication page.
            </p>
            
            {oauthCode && (
              <div className="mb-4 p-3 bg-zinc-800 rounded-lg">
                <div className="text-xs text-zinc-500 mb-1">Authorization Code</div>
                <div className="flex items-center justify-between">
                  <code className="text-2xl font-mono font-bold text-white tracking-wider">{oauthCode}</code>
                  <button 
                    onClick={() => {
                      navigator.clipboard.writeText(oauthCode);
                      setCopied('oauth');
                      setTimeout(() => setCopied(null), 2000);
                    }}
                    className="p-2 hover:bg-zinc-700 rounded transition-colors"
                  >
                    {copied === 'oauth' ? <Check size={16} className="text-green-500" /> : <Copy size={16} className="text-zinc-400" />}
                  </button>
                </div>
              </div>
            )}
            
            <div className="flex items-center gap-3">
              <button
                onClick={() => oauthUrl && open(oauthUrl)}
                className="btn btn-primary flex-1"
              >
                <ExternalLink size={16} /> Open Authentication Page
              </button>
              <button
                onClick={() => { setOauthUrl(null); setOauthDismissed(true); }}
                className="btn btn-secondary"
              >
                Dismiss
              </button>
            </div>
            
            <p className="text-xs text-zinc-500 mt-4 text-center">
              After authenticating, the server will continue starting automatically.
            </p>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="flex items-center gap-1 mb-4">
        <button
          onClick={() => setActiveTab('console')}
          className={`px-4 py-2 rounded-lg font-medium transition-colors flex items-center gap-2 ${
            activeTab === 'console' 
              ? 'bg-orange-500/15 text-orange-200'
              : 'text-zinc-400 hover:text-white hover:bg-zinc-800/50'
          }`}
        >
          <Terminal size={18} /> Console
        </button>
        <button
          onClick={() => setActiveTab('files')}
          className={`px-4 py-2 rounded-lg font-medium transition-colors flex items-center gap-2 ${
            activeTab === 'files' 
              ? 'bg-orange-500/15 text-orange-200'
              : 'text-zinc-400 hover:text-white hover:bg-zinc-800/50'
          }`}
        >
          <Folder size={18} /> Files
        </button>
        {MODRINTH_GAMES.has(server.game_type) && (
          <button
            onClick={() => setActiveTab('mods')}
            className={`px-4 py-2 rounded-lg font-medium transition-colors flex items-center gap-2 ${
              activeTab === 'mods'
                ? 'bg-orange-500/15 text-orange-200'
                : 'text-zinc-400 hover:text-white hover:bg-zinc-800/50'
            }`}
          >
            <Package size={18} /> Mods
          </button>
        )}
        <button
          onClick={() => setActiveTab('network')}
          className={`px-4 py-2 rounded-lg font-medium transition-colors flex items-center gap-2 ${
            activeTab === 'network' 
              ? 'bg-orange-500/15 text-orange-200'
              : 'text-zinc-400 hover:text-white hover:bg-zinc-800/50'
          }`}
        >
          <Globe size={18} /> Network
        </button>
        {PLAYER_ADMIN_GAMES.has(server.game_type) && (
          <button
            onClick={() => setActiveTab('players')}
            className={`px-4 py-2 rounded-lg font-medium transition-colors flex items-center gap-2 ${
              activeTab === 'players'
                ? 'bg-orange-500/15 text-orange-200'
                : 'text-zinc-400 hover:text-white hover:bg-zinc-800/50'
            }`}
          >
            <Users size={18} /> Players
          </button>
        )}
        <button
          onClick={() => setActiveTab('backups')}
          className={`px-4 py-2 rounded-lg font-medium transition-colors flex items-center gap-2 ${
            activeTab === 'backups'
              ? 'bg-orange-500/15 text-orange-200'
              : 'text-zinc-400 hover:text-white hover:bg-zinc-800/50'
          }`}
        >
          <Archive size={18} /> Backups
        </button>
        <button
          onClick={() => setActiveTab('schedules')}
          className={`px-4 py-2 rounded-lg font-medium transition-colors flex items-center gap-2 ${
            activeTab === 'schedules'
              ? 'bg-orange-500/15 text-orange-200'
              : 'text-zinc-400 hover:text-white hover:bg-zinc-800/50'
          }`}
        >
          <Clock size={18} /> Schedules
        </button>
        <button
          onClick={() => setActiveTab('metrics')}
          className={`px-4 py-2 rounded-lg font-medium transition-colors flex items-center gap-2 ${
            activeTab === 'metrics'
              ? 'bg-orange-500/15 text-orange-200'
              : 'text-zinc-400 hover:text-white hover:bg-zinc-800/50'
          }`}
        >
          <Activity size={18} /> Metrics
        </button>
        <button
          onClick={() => setActiveTab('settings')}
          className={`px-4 py-2 rounded-lg font-medium transition-colors flex items-center gap-2 ${
            activeTab === 'settings' 
              ? 'bg-orange-500/15 text-orange-200'
              : 'text-zinc-400 hover:text-white hover:bg-zinc-800/50'
          }`}
        >
          <Settings size={18} /> Settings
        </button>
      </div>

      {/* Tab Content */}
      {activeTab === 'console' && (
        <div className="card p-0 overflow-hidden">
          <div className="console-toolbar flex-wrap gap-y-2">
            <Terminal size={16} className="text-zinc-400 mr-2" />
            <span className="text-sm font-medium text-zinc-300">Console</span>

            {server.status === 'running' && (
              <span className={`ml-2 text-xs flex items-center gap-1 ${isStreaming ? 'text-green-500' : 'text-yellow-500'}`}>
                <span className={`w-1.5 h-1.5 rounded-full ${isStreaming ? 'bg-green-500 animate-pulse' : 'bg-yellow-500'}`}></span>
                {isStreaming ? 'Live' : 'Connecting...'}
              </span>
            )}

            {/* Filter pills */}
            <div className="flex items-center gap-1 ml-3">
              <button
                type="button"
                onClick={() => setLogLevelFilter('all')}
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                  logLevelFilter === 'all' ? 'bg-zinc-700 text-white' : 'text-zinc-400 hover:text-white'
                }`}
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setLogLevelFilter((f) => (f === 'error' ? 'all' : 'error'))}
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                  logLevelFilter === 'error'
                    ? 'bg-red-500/25 text-red-200'
                    : errorCount > 0
                      ? 'text-red-400 hover:bg-red-500/15'
                      : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                Errors{errorCount > 0 ? ` (${errorCount})` : ''}
              </button>
              <button
                type="button"
                onClick={() => setLogLevelFilter((f) => (f === 'warn' ? 'all' : 'warn'))}
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                  logLevelFilter === 'warn'
                    ? 'bg-yellow-500/25 text-yellow-200'
                    : warnCount > 0
                      ? 'text-yellow-400 hover:bg-yellow-500/15'
                      : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                Warns{warnCount > 0 ? ` (${warnCount})` : ''}
              </button>
            </div>

            <div className="flex-1" />

            {/* Search bar */}
            <div className="relative flex items-center mr-2">
              <Search size={12} className="absolute left-2 text-zinc-500 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="Filter logs (Ctrl+F)…"
                className="bg-zinc-900/90 border border-zinc-700/80 rounded-md pl-6 pr-6 py-0.5 text-xs text-zinc-200 placeholder-zinc-500 w-44 focus:outline-none focus:border-orange-500/60"
              />
              {logSearch && (
                <button
                  type="button"
                  onClick={() => setLogSearch('')}
                  className="absolute right-1.5 text-zinc-500 hover:text-white"
                  title="Clear search"
                >
                  <X size={11} />
                </button>
              )}
            </div>

            <span className="text-xs text-zinc-500 mr-2 tabular-nums">
              {filteredLogs.length === logs.length
                ? `${logs.length} lines`
                : `${filteredLogs.length}/${logs.length}`}
            </span>

            <button
              type="button"
              onClick={() => void handleCopyDiagnosticReport()}
              className="console-toolbar-btn inline-flex items-center gap-1"
              title="Copy sanitized diagnostic report + last 100 log lines"
            >
              {copied === 'diag' ? <Check size={12} className="text-emerald-400" /> : <FileText size={12} />}
              {copied === 'diag' ? 'Copied' : 'Report'}
            </button>
            <button onClick={handleClearLogs} className="console-toolbar-btn">Clear</button>
            <button onClick={handleRefresh} className="console-toolbar-btn">Refresh</button>

            {!autoScroll && (
              <button
                onClick={() => {
                  userScrolledRef.current = false;
                  setAutoScroll(true);
                  consoleEndRef.current?.scrollIntoView({ behavior: 'instant' });
                }}
                className="console-toolbar-btn text-sky-400"
              >
                ↓ Bottom
              </button>
            )}
          </div>

          <ConsoleOutput
            logs={filteredLogs}
            consoleRef={consoleRef}
            consoleEndRef={consoleEndRef}
            onScroll={handleScroll}
            highlightQuery={logSearch.trim()}
            emptyMessage={
              logs.length > 0
                ? 'No log lines match the current filter.'
                : server.status === 'running'
                  ? 'Waiting for logs...'
                  : server.status === 'stopping'
                    ? 'Stopping server...'
                    : 'Server is stopped. Press Start to begin.'
            }
          />

          {server.status === 'running' && gameConfig?.console && (
            <>
              {/* Quick command macros bar */}
              {canOperate && (
                <div className="flex items-center gap-1.5 px-3 py-1.5 border-t border-zinc-800/80 bg-zinc-950/50 overflow-x-auto">
                  <span className="text-[10.5px] uppercase tracking-wider text-zinc-500 font-semibold shrink-0 mr-1">
                    Macros
                  </span>
                  {macros.map((m) => (
                    <span
                      key={m}
                      className="inline-flex items-center rounded-md bg-zinc-800/80 border border-zinc-700/70 text-[11.5px] font-mono text-zinc-200 shrink-0 overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => void runConsoleCommand(m)}
                        className="px-2 py-0.5 hover:bg-orange-500/20 hover:text-orange-200 transition-colors"
                        title={`Send "${m}"`}
                      >
                        {m}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveMacro(m)}
                        className="px-1 py-0.5 text-zinc-500 hover:text-red-400 hover:bg-zinc-700/60 transition-colors"
                        title="Remove macro"
                      >
                        <X size={10} />
                      </button>
                    </span>
                  ))}
                  <button
                    type="button"
                    onClick={() => void handleAddMacro()}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-dashed border-zinc-700 text-[11px] text-zinc-400 hover:text-white hover:border-zinc-500 transition-colors shrink-0"
                    title="Add quick command macro"
                  >
                    <Plus size={10} /> Add
                  </button>
                </div>
              )}

              <div className="console-input-wrapper">
                <span className="text-green-500">❯</span>
                <input
                  ref={inputRef}
                  type="text"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  onKeyDown={handleKeyDown}
                  className="console-input"
                  placeholder="Type a command... (↑↓ for history)"
                />
                <button
                  onClick={handleSendCommand}
                  disabled={!command.trim() || !canOperate}
                  className="text-zinc-500 hover:text-white disabled:opacity-30 transition-colors"
                >
                  <Send size={16} />
                </button>
              </div>
            </>
          )}

          {server.status === 'running' && !gameConfig?.console && (
            <div className="px-4 py-3 border-t border-zinc-800 text-sm text-zinc-500 flex items-center gap-2">
              <Terminal size={16} />
              Console commands not supported for this game
            </div>
          )}
        </div>
      )}

      {activeTab === 'files' && (
        <div className="h-[600px]">
          <FileManager
            rootPath={String(server.data_path)}
            serverName={server.name}
          />
        </div>
      )}

      {activeTab === 'mods' && MODRINTH_GAMES.has(server.game_type) && (
        <ModsPanel
          serverId={server.id}
          nodeId={activeNodeId}
          serverConfig={server.config}
          canEdit={canOperate}
        />
      )}

      {activeTab === 'network' && (
        <div className="card">
          <h3 className="text-lg font-semibold mb-4 flex items-center gap-2">
            <Globe size={20} /> Network & Public Access
          </h3>
          
          <div className="space-y-4">
            {/* Local Address */}
            <div className="flex items-center justify-between p-4 bg-zinc-800/50 rounded-lg">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-cyan-500/20 flex items-center justify-center">
                  <Wifi size={20} className="text-cyan-400" />
                </div>
                <div>
                  <div className="font-medium">Local Network</div>
                  <div className="text-sm text-zinc-400">Players on your network can join</div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <code className="px-3 py-1.5 bg-zinc-900 rounded font-mono">{serverAddress}</code>
                <button 
                  onClick={() => copyToClipboard(serverAddress, 'local2')}
                  className="p-2 hover:bg-zinc-700 rounded transition-colors"
                >
                  {copied === 'local2' ? <Check size={16} className="text-green-500" /> : <Copy size={16} className="text-zinc-400" />}
                </button>
              </div>
            </div>
            
            {/* Public Address */}
            <div className="p-4 bg-zinc-800/50 rounded-lg border border-zinc-700">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-lg bg-green-500/20 flex items-center justify-center">
                    <Globe size={20} className="text-green-400" />
                  </div>
                  <div>
                    <div className="font-medium">Public Internet</div>
                    <div className="text-sm text-zinc-400">Allow anyone to join from the internet</div>
                  </div>
                </div>
              </div>
              
              {publicIP && (
                <div className="mt-4 p-3 bg-zinc-900 rounded-lg">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-sm text-zinc-400">Your Public Address</span>
                    <button 
                      onClick={() => copyToClipboard(publicAddress, 'public')}
                      className="text-xs text-sky-400 hover:text-sky-300 flex items-center gap-1"
                    >
                      {copied === 'public' ? <Check size={12} /> : <Copy size={12} />}
                      Copy
                    </button>
                  </div>
                  <code className="text-lg font-mono text-white">{publicAddress}</code>
                </div>
              )}
              
              <div className="mt-4 p-3 bg-yellow-500/10 border border-yellow-500/30 rounded-lg">
                <div className="flex items-start gap-2 text-sm text-yellow-400">
                  <span className="text-yellow-500 mt-0.5">⚠️</span>
                  <div>
                    <div className="font-medium mb-1">Port Forwarding Required</div>
                    <p className="text-yellow-400/80">
                      To make your server public, you need to forward port <strong>{server.port}</strong> (TCP/UDP) in your router settings.
                    </p>
                    <button 
                      onClick={() => open('https://portforward.com/')}
                      className="mt-2 text-yellow-300 hover:text-yellow-200 flex items-center gap-1"
                    >
                      Learn how to port forward <ExternalLink size={12} />
                    </button>
                  </div>
                </div>
              </div>
              
            </div>
          </div>
        </div>
      )}

      {activeTab === 'backups' && (
        <BackupsPanel serverId={id!} nodeId={activeNodeId} />
      )}

      {activeTab === 'schedules' && (
        <SchedulesPanel serverId={id!} nodeId={activeNodeId} />
      )}

      {activeTab === 'metrics' && (
        <MetricsPanel serverId={id!} nodeId={activeNodeId} memoryLimitMb={server.memory_mb} />
      )}

      {activeTab === 'players' && (
        <PlayersPanel serverId={id!} nodeId={activeNodeId} />
      )}

      {activeTab === 'settings' && (
        <div className="space-y-6">
          {/* Server Configuration */}
          <div className="card">
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-lg font-semibold">Game Configuration</h3>
              {isEditingConfig ? (
                <div className="flex items-center gap-2">
                  <button 
                    onClick={() => {
                      setIsEditingConfig(false);
                      setEditingConfig(server.config);
                    }} 
                    className="btn btn-secondary"
                  >
                    Cancel
                  </button>
                  <button onClick={handleSaveConfig} className="btn btn-success">
                    <Save size={16} /> Save Changes
                  </button>
                </div>
              ) : (
                <button 
                  onClick={() => setIsEditingConfig(true)} 
                  className="btn btn-secondary"
                >
                  <Settings size={16} /> Edit Configuration
                </button>
              )}
            </div>
            
            {configSaved && (
              <div className="mb-4 p-3 bg-green-500/10 border border-green-500/30 rounded-lg text-sm text-green-400 flex items-center gap-2">
                <Check size={16} /> Configuration saved! Changes will apply on next restart.
              </div>
            )}
            
            {isEditingConfig && (
              <div className="mb-4 p-3 bg-orange-500/10 border border-orange-500/30 rounded-lg text-sm text-orange-400">
                💡 Changes will be applied on next server restart
              </div>
            )}
            
            <div className="space-y-4">
              {/* Server Info */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pb-4 border-b border-zinc-800">
                <div>
                  <label className="text-xs text-zinc-500 uppercase tracking-wide">Server ID</label>
                  <div className="mt-1 font-mono text-sm">{server.id}</div>
                </div>
                <div>
                  <label className="text-xs text-zinc-500 uppercase tracking-wide">Port</label>
                  <div className="mt-1 font-mono text-sm">{server.port}</div>
                </div>
                <div>
                  <label className="text-xs text-zinc-500 uppercase tracking-wide">Game</label>
                  <div className="mt-1 text-sm">{gameConfig?.name || server.game_type}</div>
                </div>
                <div>
                  <label className="text-xs text-zinc-500 uppercase tracking-wide">Created</label>
                  <div className="mt-1 text-sm">{new Date(server.created_at).toLocaleDateString()}</div>
                </div>
              </div>
              
              {/* Configuration Options */}
              <div>
                <h4 className="font-medium mb-4">Game Settings</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {Object.entries(editingConfig)
                    .filter(([key]) => !isInternalConfig(key))
                    .map(([key, value]) => (
                    <div key={key} className="space-y-1">
                      <label className="text-sm text-zinc-400">{getConfigLabel(key)}</label>
                      {isEditingConfig ? (
                        <input
                          type={isSecretConfig(key) ? 'password' : 'text'}
                          value={editingConfig[key] || ''}
                          onChange={(e) => setEditingConfig(prev => ({ ...prev, [key]: e.target.value }))}
                          className="input"
                        />
                      ) : (
                        <div className="bg-zinc-800 rounded-lg px-3 py-2 font-mono text-sm">
                          {isSecretConfig(key) ? '••••••••' : value || '-'}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
          
          {/* Optional Idle Auto-Stop (Hibernation) — off by default */}
          {PLAYER_ADMIN_GAMES.has(server.game_type) && (
            <div className="card">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h3 className="text-lg font-semibold flex items-center gap-2">
                    <Moon size={18} className="text-sky-400" /> Auto-Stop When Idle (Optional)
                  </h3>
                  <p className="text-sm text-zinc-400 mt-1">
                    Disabled by default. When turned on, gracefully stops this server after no players have been online for the configured duration (with a 1-minute in-game warning).
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={idleEnabledDraft ?? Boolean(server.idle_stop_minutes && server.idle_stop_minutes > 0)}
                  disabled={!canAdmin}
                  onClick={() => {
                    const currentEnabled = idleEnabledDraft ?? Boolean(server.idle_stop_minutes && server.idle_stop_minutes > 0);
                    setIdleEnabledDraft(!currentEnabled);
                    if (!currentEnabled && idleMinutesDraft === null) {
                      setIdleMinutesDraft(server.idle_stop_minutes || 30);
                    }
                  }}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                    (idleEnabledDraft ?? Boolean(server.idle_stop_minutes && server.idle_stop_minutes > 0))
                      ? 'bg-orange-500'
                      : 'bg-zinc-700'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                      (idleEnabledDraft ?? Boolean(server.idle_stop_minutes && server.idle_stop_minutes > 0))
                        ? 'translate-x-6'
                        : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              {(idleEnabledDraft ?? Boolean(server.idle_stop_minutes && server.idle_stop_minutes > 0)) && (
                <div className="mt-4 flex items-center gap-2 flex-wrap">
                  {[15, 30, 60, 120].map((m) => {
                    const activeVal = idleMinutesDraft ?? (server.idle_stop_minutes || 30);
                    return (
                      <button
                        key={m}
                        type="button"
                        disabled={!canAdmin}
                        onClick={() => setIdleMinutesDraft(m)}
                        className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors ${
                          activeVal === m
                            ? 'bg-orange-500/20 border-orange-500/50 text-orange-200'
                            : 'bg-zinc-800/60 border-zinc-700 text-zinc-400 hover:text-white'
                        }`}
                      >
                        {m < 60 ? `${m} min` : `${m / 60}h`}
                      </button>
                    );
                  })}
                  <div className="flex items-center gap-1.5 ml-1">
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      disabled={!canAdmin}
                      value={idleMinutesDraft ?? (server.idle_stop_minutes || 30)}
                      onChange={(e) =>
                        setIdleMinutesDraft(Math.max(1, Math.min(1440, parseInt(e.target.value) || 1)))
                      }
                      className="input !w-20 !py-1.5 text-xs"
                      aria-label="Idle timeout in minutes"
                    />
                    <span className="text-xs text-zinc-400">minutes</span>
                  </div>
                </div>
              )}

              <div className="mt-4 flex items-center gap-3">
                <button
                  type="button"
                  disabled={!canAdmin || idleSaving}
                  onClick={async () => {
                    setIdleSaving(true);
                    const enabled = idleEnabledDraft ?? Boolean(server.idle_stop_minutes && server.idle_stop_minutes > 0);
                    const mins = enabled ? (idleMinutesDraft ?? (server.idle_stop_minutes || 30)) : null;
                    const ok = await setServerIdleStop(server.id, mins);
                    setIdleSaving(false);
                    if (ok) {
                      setIdleEnabledDraft(null);
                      setIdleMinutesDraft(null);
                      setIdleSaved(true);
                      setTimeout(() => setIdleSaved(false), 2500);
                    }
                  }}
                  className="btn btn-primary btn-sm"
                >
                  <Save size={14} /> {idleSaving ? 'Saving…' : 'Save Auto-Stop Setting'}
                </button>
                {idleSaved && (
                  <span className="text-xs text-emerald-400 flex items-center gap-1">
                    <Check size={13} /> Saved
                  </span>
                )}
                <span className="text-xs text-zinc-500 ml-auto">
                  Current: {server.idle_stop_minutes ? `Stops after ${server.idle_stop_minutes} min empty` : 'Off'}
                </span>
              </div>
            </div>
          )}

          {/* Maintenance */}
          {gameConfig?.install_script && (
            <div className="card">
              <h3 className="text-lg font-semibold mb-4 flex items-center gap-2">
                <RefreshCw size={20} /> Maintenance
              </h3>
              
              <div className="space-y-4">
                {/* Update Button */}
                <div className="flex items-center justify-between p-4 bg-zinc-800/50 rounded-lg">
                  <div>
                    <div className="font-medium">Update Server</div>
                    <div className="text-sm text-zinc-400">Run install script again to update game files (keeps your data)</div>
                  </div>
                  <button 
                    onClick={async () => {
                      setLogs([]);
                      await updateServerGame(server.id);
                    }}
                    disabled={isLoading || server.status === 'running' || server.status === 'installing' || !canAdmin}
                    className="btn btn-secondary"
                  >
                    <RefreshCw size={16} /> Update
                  </button>
                </div>
                
                {/* Reinstall Button */}
                <div className="flex items-center justify-between p-4 bg-yellow-500/5 border border-yellow-500/20 rounded-lg">
                  <div>
                    <div className="font-medium text-yellow-400">Reinstall Server</div>
                    <div className="text-sm text-zinc-400">Delete all data and reinstall from scratch</div>
                  </div>
                  <button 
                    onClick={async () => {
                      const ok = await appConfirm({
                        title: 'Reinstall this server?',
                        message: 'This DELETES ALL server data, including worlds and configs, and installs from scratch.',
                        confirmLabel: 'Reinstall',
                        danger: true,
                      });
                      if (!ok) return;
                      setLogs([]);
                      await reinstallServer(server.id);
                    }}
                    disabled={isLoading || server.status === 'running' || server.status === 'installing' || !canAdmin}
                    className="btn btn-secondary border-yellow-500/50 text-yellow-400 hover:bg-yellow-500/10"
                  >
                    <RotateCcw size={16} /> Reinstall
                  </button>
                </div>
              </div>
            </div>
          )}
          
          {/* Danger Zone */}
          <div className="card border-red-900/30">
            <h4 className="font-medium text-red-400 mb-3">Danger Zone</h4>
            <div className="flex items-center justify-between p-4 bg-red-950/20 border border-red-900/50 rounded-lg">
              <div>
                <div className="font-medium">Delete Server</div>
                <div className="text-sm text-zinc-400">Remove the server and optionally delete all data.</div>
              </div>
              <button
                onClick={() => setShowDeleteDialog(true)}
                disabled={isLoading || server.status === 'running' || !canAdmin}
                className="btn btn-danger"
              >
                <Trash2 size={18} /> Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Share dialog: a scannable QR + copyable address + optional public status page. */
function ShareServerModal({
  serverId, serverName, gameName, serverStatus, localAddress, publicAddress, onCopy, copied, onClose,
}: {
  serverId: string;
  serverName: string;
  gameName: string;
  serverStatus: string;
  localAddress: string;
  publicAddress: string;
  onCopy: (addr: string) => void;
  copied: boolean;
  onClose: () => void;
}) {
  useEscapeClose(onClose);
  const hasPublic = publicAddress.length > 0;
  const [sel, setSel] = useState<'public' | 'local'>(hasPublic ? 'public' : 'local');
  const addr = sel === 'public' && hasPublic ? publicAddress : localAddress;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div className="card card-elevated w-full max-w-sm relative" onClick={(e) => e.stopPropagation()}>
        <button
          onClick={onClose}
          className="absolute top-3 right-3 p-1 text-slate-400 hover:text-white rounded transition-colors"
          title="Close"
        >
          <X size={16} />
        </button>

        <div className="text-center mb-4">
          <div className="eyebrow mb-1">Share</div>
          <h2 className="text-lg font-bold text-slate-100 truncate">{serverName}</h2>
          <p className="text-[12.5px] text-slate-400">{gameName}</p>
        </div>

        {hasPublic && (
          <div className="flex gap-1 mb-3 p-1 bg-[var(--color-surface)] rounded-lg">
            <button
              className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-[12.5px] font-medium transition-colors ${sel === 'public' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'}`}
              onClick={() => setSel('public')}
            >
              <Globe size={13} /> Public
            </button>
            <button
              className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-[12.5px] font-medium transition-colors ${sel === 'local' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'}`}
              onClick={() => setSel('local')}
            >
              <Wifi size={13} /> Local
            </button>
          </div>
        )}

        <div className="flex justify-center mb-4">
          <div className="p-3 bg-white rounded-xl">
            <QRCodeSVG value={addr} size={184} level="M" />
          </div>
        </div>

        <div className="flex items-center gap-2 px-3 py-2 bg-[var(--color-surface)] rounded-lg border border-[var(--color-border)]">
          <code className="font-mono text-[13px] text-slate-100 flex-1 truncate">{addr}</code>
          <button
            onClick={() => onCopy(addr)}
            className="p-1.5 hover:bg-slate-700/60 rounded transition-colors shrink-0"
            title="Copy address"
          >
            {copied ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} className="text-slate-400" />}
          </button>
        </div>

        <p className="text-[11.5px] text-slate-500 mt-3 text-center">
          {sel === 'public' && hasPublic
            ? 'Friends scan this or paste the address into the game. Public access needs the port forwarded on your router.'
            : 'Players on your local network scan this or paste the address into the game.'}
        </p>

        <PublicStatusSection
          serverId={serverId}
          serverName={serverName}
          gameName={gameName}
          serverStatus={serverStatus}
          connectAddress={publicAddress || localAddress}
        />
      </div>
    </div>
  );
}
