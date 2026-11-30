/** Modrinth 1-click Mod & Plugin browser + installed `.jar` manager (local & remote VPS). */
import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Package,
  Search,
  Download,
  Trash2,
  Loader2,
  Check,
  RotateCcw,
  Sparkles,
  Power,
} from 'lucide-react';
import { describeError } from '../utils/errors';
import { appConfirm } from '../stores/dialogStore';

interface ModrinthHit {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  downloads: number;
  iconUrl?: string | null;
  projectType: string;
  versions: string[];
  categories: string[];
}

interface ModrinthFile {
  url: string;
  filename: string;
  primary: boolean;
  size: number;
}

interface ModrinthVersion {
  id: string;
  name: string;
  versionNumber: string;
  gameVersions: string[];
  loaders: string[];
  datePublished: string;
  files: ModrinthFile[];
}

interface InstalledMod {
  filename: string;
  displayName: string;
  size: number;
  enabled: boolean;
}

const PLUGIN_TYPES = new Set(['PAPER', 'SPIGOT', 'PURPUR', 'BUKKIT', 'PUFFERFISH', 'FOLIA']);

function inferDefaults(config: Record<string, string>) {
  const serverType = (config.TYPE ?? '').toUpperCase();
  const isPlugin = PLUGIN_TYPES.has(serverType);
  const loader =
    serverType === 'PAPER' || serverType === 'PURPUR' || serverType === 'SPIGOT' || serverType === 'BUKKIT'
      ? serverType.toLowerCase()
      : serverType === 'FABRIC' || serverType === 'FORGE' || serverType === 'NEOFORGE' || serverType === 'QUILT'
        ? serverType.toLowerCase()
        : isPlugin
          ? 'paper'
          : 'fabric';
  const rawVer = (config.VERSION ?? '').trim();
  const gameVersion = rawVer && rawVer.toUpperCase() !== 'LATEST' ? rawVer : '';
  return {
    folder: (isPlugin ? 'plugins' : 'mods') as 'mods' | 'plugins',
    loader,
    gameVersion,
  };
}

function fmtDownloads(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function fmtSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

export function ModsPanel({
  serverId,
  nodeId,
  serverConfig,
  canEdit,
}: {
  serverId: string;
  nodeId: string;
  serverConfig: Record<string, string>;
  canEdit: boolean;
}) {
  const defaults = inferDefaults(serverConfig);
  const [subTab, setSubTab] = useState<'installed' | 'browse'>('installed');
  const [folder, setFolder] = useState<'mods' | 'plugins'>(defaults.folder);
  const [installed, setInstalled] = useState<InstalledMod[]>([]);
  const [loadingInstalled, setLoadingInstalled] = useState(true);
  const [installedTick, setInstalledTick] = useState(0);

  // Browse state
  const [query, setQuery] = useState('');
  const [loader, setLoader] = useState(defaults.loader);
  const [gameVersion, setGameVersion] = useState(defaults.gameVersion);
  const [hits, setHits] = useState<ModrinthHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [installedJustNow, setInstalledJustNow] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);

  const reloadInstalled = useCallback(() => {
    setLoadingInstalled(true);
    setInstalledTick((t) => t + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    invoke<InstalledMod[]>('list_installed_mods', { serverId, folder, nodeId })
      .then((list) => {
        if (!cancelled) {
          setInstalled(list);
          setErr(null);
        }
      })
      .catch((e) => {
        if (!cancelled) setErr(describeError(e));
      })
      .finally(() => {
        if (!cancelled) setLoadingInstalled(false);
      });
    return () => {
      cancelled = true;
    };
  }, [serverId, folder, nodeId, installedTick]);

  const runSearch = useCallback(async (q: string, f: 'mods' | 'plugins', l: string, gv: string) => {
    setSearching(true);
    setErr(null);
    try {
      const res = await invoke<ModrinthHit[]>('search_modrinth', {
        query: q,
        projectType: f === 'plugins' ? 'plugin' : 'mod',
        loader: l || null,
        gameVersion: gv.trim() || null,
        limit: 20,
      });
      setHits(res);
    } catch (e) {
      setErr(describeError(e));
    } finally {
      setSearching(false);
    }
  }, []);

  async function handleInstall(hit: ModrinthHit) {
    setBusyId(hit.projectId);
    setErr(null);
    try {
      const versions = await invoke<ModrinthVersion[]>('get_modrinth_versions', {
        projectId: hit.projectId,
        loader: loader || null,
        gameVersion: gameVersion.trim() || null,
      });
      const chosen = versions[0];
      if (!chosen) {
        throw new Error(
          `No compatible ${loader || ''} build found${gameVersion ? ` for Minecraft ${gameVersion}` : ''}. Try clearing the version filter.`,
        );
      }
      const primary = chosen.files.find((f) => f.primary) ?? chosen.files[0];
      if (!primary) throw new Error('Modrinth version has no downloadable .jar file.');
      const filename = await invoke<string>('install_modrinth_mod', {
        serverId,
        folder,
        downloadUrl: primary.url,
        filename: primary.filename,
        nodeId,
      });
      setInstalledJustNow((prev) => ({ ...prev, [hit.projectId]: filename }));
      reloadInstalled();
    } catch (e) {
      setErr(describeError(e));
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggle(m: InstalledMod) {
    setBusyId(m.filename);
    setErr(null);
    try {
      await invoke('toggle_installed_mod', {
        serverId,
        folder,
        filename: m.filename,
        enabled: !m.enabled,
        nodeId,
      });
      reloadInstalled();
    } catch (e) {
      setErr(describeError(e));
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(m: InstalledMod) {
    const ok = await appConfirm({
      title: `Remove ${m.displayName}?`,
      message: `Deletes ${folder}/${m.filename} from the server.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    setBusyId(m.filename);
    setErr(null);
    try {
      await invoke('delete_installed_mod', {
        serverId,
        folder,
        filename: m.filename,
        nodeId,
      });
      reloadInstalled();
    } catch (e) {
      setErr(describeError(e));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="card">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <Package size={16} className="text-emerald-400" />
            <span className="font-medium text-zinc-200">Mods &amp; Plugins</span>
            <div className="ml-2 flex rounded-lg bg-zinc-800/80 p-0.5 border border-zinc-700/60 text-xs">
              <button
                type="button"
                onClick={() => setSubTab('installed')}
                className={`px-2.5 py-1 rounded-md transition-colors ${
                  subTab === 'installed' ? 'bg-zinc-700 text-white font-medium' : 'text-zinc-400 hover:text-white'
                }`}
              >
                Installed ({installed.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setSubTab('browse');
                  if (hits.length === 0) void runSearch(query, folder, loader, gameVersion);
                }}
                className={`px-2.5 py-1 rounded-md transition-colors flex items-center gap-1 ${
                  subTab === 'browse' ? 'bg-emerald-500/20 text-emerald-200 font-medium' : 'text-zinc-400 hover:text-white'
                }`}
              >
                <Sparkles size={11} /> Browse Modrinth
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={folder}
              onChange={(e) => {
                const next = e.target.value as 'mods' | 'plugins';
                setFolder(next);
                setLoader(next === 'plugins' ? 'paper' : 'fabric');
                if (subTab === 'browse') void runSearch(query, next, next === 'plugins' ? 'paper' : 'fabric', gameVersion);
              }}
              className="input !py-1 !px-2.5 text-xs !w-auto"
              aria-label="Target folder"
            >
              <option value="plugins">plugins/ (Paper / Spigot / Purpur)</option>
              <option value="mods">mods/ (Fabric / Forge / NeoForge)</option>
            </select>
            <button
              type="button"
              onClick={reloadInstalled}
              className="icon-btn text-zinc-400 hover:text-white"
              title="Refresh"
            >
              <RotateCcw size={14} className={loadingInstalled ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>
        <p className="text-xs text-zinc-500 mt-1.5">
          Installs directly into <code className="text-zinc-400">/{folder}</code> on this node (works on both local Docker and remote VPS agents). Restart the server after making changes.
        </p>
      </div>

      {err && (
        <div className="rounded-lg border border-red-500/30 bg-red-950/30 px-3 py-2 text-xs text-red-300 break-words">
          {err}
        </div>
      )}

      {subTab === 'installed' ? (
        <div className="card">
          {loadingInstalled ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-zinc-400">
              <Loader2 size={16} className="animate-spin" /> Loading /{folder}…
            </div>
          ) : installed.length === 0 ? (
            <div className="text-center py-10">
              <Package size={28} className="mx-auto text-zinc-600 mb-2" />
              <div className="text-sm font-medium text-zinc-300">No {folder} installed yet</div>
              <p className="text-xs text-zinc-500 mt-1 mb-4">
                Browse Modrinth to install popular {folder} with one click.
              </p>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setSubTab('browse');
                  void runSearch('', folder, loader, gameVersion);
                }}
              >
                <Search size={13} /> Browse Modrinth
              </button>
            </div>
          ) : (
            <div className="divide-y divide-zinc-800/80">
              {installed.map((m) => (
                <div key={m.filename} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <div className={`text-sm font-medium truncate ${m.enabled ? 'text-zinc-100' : 'text-zinc-500 line-through'}`}>
                      {m.displayName}
                    </div>
                    <div className="text-xs text-zinc-500 font-mono truncate">
                      {m.filename} · {fmtSize(m.size)}
                    </div>
                  </div>
                  {canEdit && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={busyId === m.filename}
                        onClick={() => void handleToggle(m)}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors inline-flex items-center gap-1 ${
                          m.enabled
                            ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/25'
                            : 'bg-zinc-800 border-zinc-700 text-zinc-400 hover:text-white'
                        }`}
                        title={m.enabled ? 'Disable (rename to .disabled)' : 'Enable'}
                      >
                        <Power size={11} /> {m.enabled ? 'Enabled' : 'Disabled'}
                      </button>
                      <button
                        type="button"
                        disabled={busyId === m.filename}
                        onClick={() => void handleDelete(m)}
                        className="p-1.5 rounded-md text-zinc-500 hover:text-red-400 hover:bg-red-950/40 transition-colors"
                        title="Remove file"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <form
            className="card flex items-center gap-2 flex-wrap"
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch(query, folder, loader, gameVersion);
            }}
          >
            <div className="relative flex-1 min-w-[180px]">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search Modrinth ${folder} (e.g. Lithium, Chunky, EssentialsX)…`}
                className="input !pl-8 !py-1.5 text-sm"
              />
            </div>
            <select
              value={loader}
              onChange={(e) => setLoader(e.target.value)}
              className="input !w-auto !py-1.5 text-xs"
              aria-label="Loader"
            >
              {folder === 'plugins' ? (
                <>
                  <option value="paper">Paper</option>
                  <option value="purpur">Purpur</option>
                  <option value="spigot">Spigot</option>
                  <option value="bukkit">Bukkit</option>
                  <option value="">Any loader</option>
                </>
              ) : (
                <>
                  <option value="fabric">Fabric</option>
                  <option value="neoforge">NeoForge</option>
                  <option value="forge">Forge</option>
                  <option value="quilt">Quilt</option>
                  <option value="">Any loader</option>
                </>
              )}
            </select>
            <input
              type="text"
              value={gameVersion}
              onChange={(e) => setGameVersion(e.target.value)}
              placeholder="MC version (e.g. 1.21.4)"
              className="input !w-36 !py-1.5 text-xs"
            />
            <button type="submit" disabled={searching} className="btn btn-primary btn-sm">
              {searching ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
              Search
            </button>
          </form>

          {searching ? (
            <div className="card flex items-center justify-center gap-2 py-10 text-sm text-zinc-400">
              <Loader2 size={16} className="animate-spin" /> Searching Modrinth…
            </div>
          ) : hits.length === 0 ? (
            <div className="card text-center py-8 text-sm text-zinc-500">
              No projects matched. Try broadening the search or clearing the MC version filter.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {hits.map((hit) => {
                const doneFile = installedJustNow[hit.projectId];
                const isBusy = busyId === hit.projectId;
                return (
                  <div
                    key={hit.projectId}
                    className="card !p-3.5 flex items-start gap-3 hover:border-zinc-700 transition-colors"
                  >
                    {hit.iconUrl ? (
                      <img
                        src={hit.iconUrl}
                        alt=""
                        className="w-11 h-11 rounded-lg object-cover bg-zinc-800 shrink-0"
                      />
                    ) : (
                      <div className="w-11 h-11 rounded-lg bg-zinc-800 flex items-center justify-center shrink-0">
                        <Package size={18} className="text-zinc-500" />
                      </div>
                    )}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-sm text-zinc-100 truncate">{hit.title}</div>
                          <div className="text-[11px] text-zinc-500">
                            by {hit.author || 'unknown'} · {fmtDownloads(hit.downloads)} downloads
                          </div>
                        </div>
                        {canEdit && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleInstall(hit)}
                            className={`btn btn-sm shrink-0 ${doneFile ? 'btn-success' : 'btn-secondary'}`}
                            title={doneFile ? `Installed ${doneFile}` : 'Download latest compatible .jar'}
                          >
                            {isBusy ? (
                              <Loader2 size={12} className="animate-spin" />
                            ) : doneFile ? (
                              <Check size={12} />
                            ) : (
                              <Download size={12} />
                            )}
                            {doneFile ? 'Installed' : 'Install'}
                          </button>
                        )}
                      </div>
                      <p className="text-xs text-zinc-400 mt-1.5 line-clamp-2 leading-snug">
                        {hit.description}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
