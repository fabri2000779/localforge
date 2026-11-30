/** Opt-in Public Server Status Page controls (embedded in ServerDetail's Share modal). */
import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Globe, Check, Copy, Loader2, Trash2, RefreshCw } from 'lucide-react';
import { useAuthStore } from '../stores/authStore';
import { describeError } from '../utils/errors';

interface CloudStatusPage {
  slug: string;
  serverId: string;
  displayName: string;
  gameLabel?: string | null;
  connectAddress?: string | null;
  status: string;
  playersOnline?: number | null;
  playersMax?: number | null;
  enabled: boolean;
  publicUrl: string;
  badgeUrl: string;
}

function suggestSlug(name: string, id: string): string {
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return clean.length >= 3 ? clean : `server-${id.slice(0, 6).toLowerCase()}`;
}

export function PublicStatusSection({
  serverId,
  serverName,
  gameName,
  serverStatus,
  connectAddress,
}: {
  serverId: string;
  serverName: string;
  gameName: string;
  serverStatus: string;
  connectAddress: string;
}) {
  const me = useAuthStore((s) => s.me);
  const [page, setPage] = useState<CloudStatusPage | null>(null);
  const [loading, setLoading] = useState(Boolean(me));
  const [saving, setSaving] = useState(false);
  const [slug, setSlug] = useState(() => suggestSlug(serverName, serverId));
  const [addr, setAddr] = useState(connectAddress);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!me) return;
    let cancelled = false;
    invoke<CloudStatusPage[]>('cloud_status_pages_list')
      .then((pages) => {
        if (cancelled) return;
        const found = pages.find((p) => p.serverId === serverId) ?? null;
        setPage(found);
        if (found) {
          setSlug(found.slug);
          setAddr(found.connectAddress ?? connectAddress);
        }
      })
      .catch(() => {
        /* ignore if offline or unauthenticated */
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [me, serverId, connectAddress]);

  if (!me) {
    return (
      <div className="mt-4 pt-4 border-t border-slate-800 text-center">
        <div className="text-[11.5px] text-slate-500">
          Sign in to LocalForge Cloud in Settings to publish a live public status page &amp; Discord badge.
        </div>
      </div>
    );
  }

  async function save(enabled = true) {
    setSaving(true);
    setErr(null);
    try {
      const saved = await invoke<CloudStatusPage>('cloud_status_page_upsert', {
        serverId,
        slug: slug.trim().toLowerCase(),
        displayName: serverName,
        gameLabel: gameName,
        connectAddress: addr.trim() || null,
        status: serverStatus,
        playersOnline: null,
        playersMax: null,
        enabled,
      });
      setPage(saved);
    } catch (e) {
      setErr(describeError(e));
    } finally {
      setSaving(false);
    }
  }

  async function syncNow() {
    setSaving(true);
    setErr(null);
    try {
      await invoke('cloud_status_page_heartbeat', {
        serverId,
        status: serverStatus,
        playersOnline: null,
        playersMax: null,
      });
      setCopiedKey('synced');
      setTimeout(() => setCopiedKey(null), 1800);
    } catch (e) {
      setErr(describeError(e));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    setSaving(true);
    setErr(null);
    try {
      await invoke('cloud_status_page_delete', { serverId });
      setPage(null);
    } catch (e) {
      setErr(describeError(e));
    } finally {
      setSaving(false);
    }
  }

  function copyText(text: string, key: string) {
    void navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  }

  const shieldsMd = page
    ? `![${page.displayName}](https://img.shields.io/endpoint?url=${encodeURIComponent(page.badgeUrl)})`
    : '';

  return (
    <div className="mt-4 pt-4 border-t border-slate-800 space-y-2.5 text-left">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
          <Globe size={13} className="text-sky-400" /> Public status page
        </span>
        {page && (
          <span className="text-[10.5px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300">
            Live
          </span>
        )}
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-slate-500 py-2">
          <Loader2 size={12} className="animate-spin" /> Checking…
        </div>
      ) : (
        <>
          <div className="space-y-2">
            <div>
              <label className="text-[11px] text-slate-400">URL slug</label>
              <input
                type="text"
                value={slug}
                onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
                placeholder="my-survival-smp"
                className="input !py-1.5 text-xs font-mono mt-0.5"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-400">Public connect address (optional)</label>
              <input
                type="text"
                value={addr}
                onChange={(e) => setAddr(e.target.value)}
                placeholder="play.example.gg:25565"
                className="input !py-1.5 text-xs font-mono mt-0.5"
              />
            </div>
          </div>

          {err && <div className="text-xs text-red-400 break-words">{err}</div>}

          {page ? (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-900/80 border border-slate-700/70">
                <code className="text-[11.5px] font-mono text-sky-300 flex-1 truncate">
                  {page.publicUrl}
                </code>
                <button
                  type="button"
                  onClick={() => copyText(page.publicUrl, 'url')}
                  className="p-1 hover:bg-slate-700/60 rounded"
                  title="Copy status URL"
                >
                  {copiedKey === 'url' ? (
                    <Check size={12} className="text-emerald-400" />
                  ) : (
                    <Copy size={12} className="text-slate-400" />
                  )}
                </button>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void save(true)}
                  className="btn btn-primary btn-sm flex-1 justify-center"
                >
                  Save
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void syncNow()}
                  className="btn btn-secondary btn-sm"
                  title="Push current server status now"
                >
                  {copiedKey === 'synced' ? <Check size={12} className="text-emerald-400" /> : <RefreshCw size={12} />}
                </button>
                <button
                  type="button"
                  onClick={() => copyText(shieldsMd, 'badge')}
                  className="btn btn-secondary btn-sm"
                  title="Copy Markdown Shields.io badge"
                >
                  {copiedKey === 'badge' ? 'Copied!' : 'Badge MD'}
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void remove()}
                  className="btn btn-danger btn-sm"
                  title="Disable & delete status page"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              disabled={saving || slug.trim().length < 3}
              onClick={() => void save(true)}
              className="btn btn-primary btn-sm w-full justify-center"
            >
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Globe size={13} />}
              Publish Status Page
            </button>
          )}
        </>
      )}
    </div>
  );
}
