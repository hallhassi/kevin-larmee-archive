import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  generateBulkCliScript,
  generateCloudflareWorkerCode,
  generateGitHubPagesWorkflow,
  generateWranglerToml,
} from '../lib/cloudflareTemplates';
import type { ArchiveMeta } from '../types/archive';

interface CloudflareGuideDrawerProps {
  open: boolean;
  ownerEmail: string;
  meta: ArchiveMeta;
  onClose: () => void;
  onSaveSettings: (fields: {
    r2PublicBaseUrl: string;
    useCfTransform: boolean;
    workerUploadUrl: string;
  }) => Promise<void>;
}

function downloadTextFile(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function CloudflareGuideDrawer({
  open,
  ownerEmail,
  meta,
  onClose,
  onSaveSettings,
}: CloudflareGuideDrawerProps) {
  const [r2Base, setR2Base] = useState(meta.r2PublicBaseUrl);
  const [useCfTransform, setUseCfTransform] = useState(meta.useCfTransform);
  const [workerUrl, setWorkerUrl] = useState(meta.workerUploadUrl);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState('');
  const [activeTab, setActiveTab] = useState<'setup' | 'worker' | 'cli' | 'ghpages'>('setup');

  useEffect(() => {
    setR2Base(meta.r2PublicBaseUrl);
    setUseCfTransform(meta.useCfTransform);
    setWorkerUrl(meta.workerUploadUrl);
  }, [meta.r2PublicBaseUrl, meta.useCfTransform, meta.workerUploadUrl]);

  if (!open) return null;

  const workerCode = generateCloudflareWorkerCode(firebaseConfig.projectId, ownerEmail);
  const wranglerToml = generateWranglerToml();
  const cliScript = generateBulkCliScript();
  const ghWorkflow = generateGitHubPagesWorkflow();

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedNotice('');
    try {
      await onSaveSettings({
        r2PublicBaseUrl: r2Base.trim(),
        useCfTransform,
        workerUploadUrl: workerUrl.trim(),
      });
      setSavedNotice('Cloudflare R2 settings saved to Firestore.');
    } catch (err) {
      setSavedNotice(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/45" onClick={onClose}>
      <div
        className="w-full max-w-2xl h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)] border-l border-[var(--border)] p-6 space-y-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
          <h2 className="text-base font-bold">Cloudflare R2 ($0 Free Tier) &amp; GitHub Pages</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Cloudflare guide"
            className="p-1 hover:bg-[var(--surface)] cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Navigation tabs */}
        <div className="flex flex-wrap gap-4 border-b border-[var(--border)] pb-2 text-xs">
          {(
            [
              ['setup', '1. R2 & Settings'],
              ['worker', '2. Auth Worker'],
              ['cli', '3. 9 GB Bulk CLI'],
              ['ghpages', '4. GitHub Pages & Roadmap'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`cursor-pointer ${
                activeTab === id ? 'underline font-bold' : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {activeTab === 'setup' && (
          <div className="space-y-5 text-xs leading-relaxed">
            <div className="bg-[var(--surface)] p-4 space-y-2">
              <div className="font-bold">Staying strictly at $0/month on Cloudflare</div>
              <ul className="list-disc pl-4 space-y-1 text-[var(--muted)]">
                <li>
                  <strong className="text-[var(--fg)]">R2 Free Tier:</strong> 10 GB-month standard
                  storage, 1M Class A ops, 10M Class B ops, $0 egress. Your 9 GB archive fits under
                  the 10 GB ceiling (monitored in Top View).
                </li>
                <li>
                  <strong className="text-[var(--fg)]">Image Transformations Free Tier:</strong>{' '}
                  5,000 unique transformations/month with a hard stop (never auto-bills). Using
                  <code>format=auto,width=300</code> for grid thumbnails and{' '}
                  <code>format=auto,width=3000</code> for bottom view stays under the 5,000/month
                  free cap (3,000 transforms for 1,500 drawings) and caches locally in IndexedDB.
                </li>
                <li>
                  <strong className="text-[var(--fg)]">R2 Custom Metadata:</strong> Flattened
                  hash keys (<code>drawings/&lt;sha256&gt;.jpg</code>) avoid `?` URL issues while
                  storing your full original folder path &amp; filename directly inside R2 object
                  custom metadata.
                </li>
              </ul>
            </div>

            <ol className="list-decimal pl-4 space-y-2 text-[var(--muted)]">
              <li>Create a Cloudflare account and enable R2 (payment card required to activate, $0 billed inside free tier).</li>
              <li>Create a Standard R2 bucket named <code>drawing-archive</code>.</li>
              <li>Connect a custom domain (e.g. <code>https://img.yourdomain.com</code>) under Bucket Settings → Custom Domains, and enable <strong>Cloudflare Images → Transformations</strong> on that zone (Free plan).</li>
              <li>Configure CORS on the R2 bucket to allow <code>GET</code> from your GitHub Pages / localhost origin so the Web Worker can cache thumbnails.</li>
            </ol>

            <form onSubmit={handleSave} className="space-y-3 pt-2 border-t border-[var(--border)]">
              <div className="space-y-1">
                <label className="block font-bold">R2 Custom Domain / Public Base URL</label>
                <input
                  type="url"
                  value={r2Base}
                  onChange={(e) => setR2Base(e.target.value)}
                  placeholder="https://img.yourdomain.com"
                  className="w-full px-3 py-2 border border-[var(--border)] bg-transparent font-mono text-xs"
                />
              </div>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useCfTransform}
                  onChange={(e) => setUseCfTransform(e.target.checked)}
                />
                <span>
                  Use Cloudflare <code>format=auto</code> transforms (<code>width=300</code> thumbs, <code>width=3000</code> bottom view)
                </span>
              </label>

              <div className="space-y-1">
                <label className="block font-bold">Cloudflare Auth Worker URL (for browser uploads &amp; permanent deletes)</label>
                <input
                  type="url"
                  value={workerUrl}
                  onChange={(e) => setWorkerUrl(e.target.value)}
                  placeholder="https://drawing-archive-r2-worker.your-subdomain.workers.dev"
                  className="w-full px-3 py-2 border border-[var(--border)] bg-transparent font-mono text-xs"
                />
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 border border-[var(--fg)] hover:bg-[var(--surface)] cursor-pointer disabled:opacity-40"
                >
                  {saving ? 'Saving…' : 'Save R2 settings'}
                </button>
                {savedNotice && <span className="font-mono text-[var(--muted)]">{savedNotice}</span>}
              </div>
            </form>
          </div>
        )}

        {activeTab === 'worker' && (
          <div className="space-y-3 text-xs">
            <p className="text-[var(--muted)] leading-relaxed">
              This Worker verifies your Firebase Google Sign-In JWT on every request (100,000 free
              requests/day) so zero R2 credentials ever live in your browser bundle or GitHub Pages
              repo. Deploy with <code>npx wrangler deploy</code>.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => downloadTextFile('worker.js', workerCode)}
                className="px-3 py-1.5 border border-[var(--fg)] hover:bg-[var(--surface)] cursor-pointer"
              >
                Download worker.js
              </button>
              <button
                type="button"
                onClick={() => downloadTextFile('wrangler.toml', wranglerToml)}
                className="px-3 py-1.5 border border-[var(--border)] hover:border-[var(--fg)] cursor-pointer"
              >
                Download wrangler.toml
              </button>
              <button
                type="button"
                onClick={() => void navigator.clipboard.writeText(workerCode)}
                className="px-3 py-1.5 border border-[var(--border)] hover:border-[var(--fg)] cursor-pointer"
              >
                Copy worker.js
              </button>
            </div>
            <pre className="p-3 bg-[var(--surface)] border border-[var(--border)] overflow-x-auto text-[11px] font-mono max-h-[55vh]">
              {workerCode}
            </pre>
          </div>
        )}

        {activeTab === 'cli' && (
          <div className="space-y-3 text-xs">
            <p className="text-[var(--muted)] leading-relaxed">
              For your initial 9 GB (1,500 drawings), run this resumable Node script locally. It
              flattens paths into SHA-256 keys, attaches original paths and special-character
              filenames into R2 custom metadata, skips already-uploaded hashes, and writes{' '}
              <code>archive-manifest.json</code> for one-click import inside the Import drawer.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => downloadTextFile('bulk-ingest-r2.mjs', cliScript)}
                className="px-3 py-1.5 border border-[var(--fg)] hover:bg-[var(--surface)] cursor-pointer"
              >
                Download bulk-ingest-r2.mjs
              </button>
              <button
                type="button"
                onClick={() => void navigator.clipboard.writeText(cliScript)}
                className="px-3 py-1.5 border border-[var(--border)] hover:border-[var(--fg)] cursor-pointer"
              >
                Copy script
              </button>
            </div>
            <pre className="p-3 bg-[var(--surface)] border border-[var(--border)] overflow-x-auto text-[11px] font-mono max-h-[55vh]">
              {cliScript}
            </pre>
          </div>
        )}

        {activeTab === 'ghpages' && (
          <div className="space-y-4 text-xs leading-relaxed">
            <p className="text-[var(--muted)]">
              Production builds automatically use relative asset paths (<code>base: &apos;./&apos;</code>)
              so the app works immediately on GitHub Pages subpaths and later when you move your
              custom domain. Add your GitHub Pages domain to Firebase Console → Authentication →
              Settings → Authorized domains.
            </p>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => downloadTextFile('deploy.yml', ghWorkflow)}
                className="px-3 py-1.5 border border-[var(--fg)] hover:bg-[var(--surface)] cursor-pointer"
              >
                Download .github/workflows/deploy.yml
              </button>
              <button
                type="button"
                onClick={() => void navigator.clipboard.writeText(ghWorkflow)}
                className="px-3 py-1.5 border border-[var(--border)] hover:border-[var(--fg)] cursor-pointer"
              >
                Copy workflow
              </button>
            </div>

            <pre className="p-3 bg-[var(--surface)] border border-[var(--border)] overflow-x-auto text-[11px] font-mono">
              {ghWorkflow}
            </pre>

            <div className="bg-[var(--surface)] p-4 space-y-1.5">
              <div className="font-bold">Future Roadmap (Existing Repo Merge &amp; Custom Domain)</div>
              <ol className="list-decimal pl-4 space-y-1 text-[var(--muted)]">
                <li>Run <code>bulk-ingest-r2.mjs</code> on your existing repo&apos;s image folder—identical SHA-256 files deduplicate automatically in R2, and near-duplicates are flagged with the <code>duplicate</code> tag by the local dHash scanner.</li>
                <li>Add your custom domain in GitHub Pages Settings and add a CNAME record in Cloudflare DNS.</li>
                <li>Add the custom domain to Firebase Auth Authorized Domains to keep <code>/?edit</code> sign-in active.</li>
              </ol>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
