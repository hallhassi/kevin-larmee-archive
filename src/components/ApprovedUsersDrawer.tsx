import { useEffect, useState } from 'react';
import { Trash2, X } from 'lucide-react';
import {
  addApprovedUser,
  fetchApprovedUsers,
  isValidEmailAddress,
  removeApprovedUser,
} from '../lib/archiveService';
import type { ApprovedUser } from '../types/archive';

interface ApprovedUsersDrawerProps {
  open: boolean;
  ownerUid: string;
  onClose: () => void;
}

export function ApprovedUsersDrawer({
  open,
  ownerUid,
  onClose,
}: ApprovedUsersDrawerProps) {
  const [users, setUsers] = useState<ApprovedUser[]>([]);
  const [emailInput, setEmailInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError('');
    fetchApprovedUsers()
      .then((list) => {
        if (active) setUsers(list);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  if (!open) return null;

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = emailInput.trim().toLowerCase();
    if (!isValidEmailAddress(cleaned)) {
      setError('Enter a valid Google email address.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const added = await addApprovedUser(cleaned, ownerUid);
      setUsers((prev) =>
        [...prev.filter((u) => u.email !== added.email), added].sort((a, b) =>
          a.email.localeCompare(b.email),
        ),
      );
      setEmailInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async (email: string) => {
    setSaving(true);
    setError('');
    try {
      await removeApprovedUser(email);
      setUsers((prev) => prev.filter((u) => u.email !== email));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/45" onClick={onClose}>
      <div
        className="w-full max-w-md h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)] border-l border-[var(--border)] p-6 space-y-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
          <h2 className="text-base font-bold">Approved Google Users</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close approved users"
            className="p-1 hover:bg-[var(--surface)] cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        <p className="text-xs text-[var(--muted)] leading-relaxed">
          Approved Google accounts can create, edit, and delete collections and tags, and organize
          drawings into them. They cannot see Trash or owner tools and cannot delete photos.
        </p>

        <form onSubmit={handleAdd} className="flex gap-2">
          <input
            type="email"
            value={emailInput}
            onChange={(e) => setEmailInput(e.target.value)}
            placeholder="friend@gmail.com"
            required
            className="flex-1 min-w-0 px-3 py-2 border border-[var(--border)] bg-transparent font-mono text-xs"
          />
          <button
            type="submit"
            disabled={saving}
            className="px-3 py-2 text-xs border border-[var(--fg)] hover:bg-[var(--surface)] disabled:opacity-40 cursor-pointer shrink-0"
          >
            Approve
          </button>
        </form>

        {error && <div className="text-xs font-mono border border-[var(--fg)] p-2.5">{error}</div>}

        <div className="space-y-2">
          <div className="text-xs font-mono text-[var(--muted)]">
            {loading ? 'loading…' : `${users.length} approved user${users.length === 1 ? '' : 's'}`}
          </div>
          {!loading && users.length === 0 && (
            <div className="text-xs text-[var(--muted)] py-4">
              No approved editors yet. Visitors without approval have read-only access.
            </div>
          )}
          <div className="divide-y divide-[var(--border)] border-t border-b border-[var(--border)]">
            {users.map((u) => (
              <div key={u.email} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                <span className="font-mono truncate">{u.email}</span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleRemove(u.email)}
                  aria-label={`Remove ${u.email}`}
                  className="p-1 text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer disabled:opacity-40"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
