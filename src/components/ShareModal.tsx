'use client';
import { useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useBoardContext } from '@/context/BoardContext';
import { X, Link as LinkIcon, ChevronDown, Copy, Check } from 'lucide-react';
import { getInitials } from '@/utils/storage';
import { createShareLinkAction, getShareLinkAction, revokeShareLinkAction } from '@/actions/boardActions';
import { useConfirm } from './ConfirmDialog';
import styles from './ShareModal.module.css';

interface Props {
  onClose: () => void;
}

/** Read-only public link: anyone with it can view the board without signing in. Admins manage it. */
function ShareLinkSection({ boardId, isAdmin }: { boardId: string; isAdmin: boolean }) {
  const confirm = useConfirm();
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isAdmin) return;
    let live = true;
    getShareLinkAction(boardId).then((t) => { if (live) setToken(t); }).catch(() => { if (live) setToken(null); });
    return () => { live = false; };
  }, [boardId, isAdmin]);

  const url = token ? `${window.location.origin}/share/${token}` : '';

  async function copy(text: string) {
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  async function create() {
    setBusy(true); setError('');
    try {
      const t = await createShareLinkAction(boardId);
      setToken(t);
      await copy(`${window.location.origin}/share/${t}`);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not create the link'); }
    setBusy(false);
  }

  async function revoke() {
    if (!(await confirm('Anyone using the current link will lose access. You can create a new link later.', { title: 'Turn off link?', confirmLabel: 'Turn off', danger: true }))) return;
    setBusy(true); setError('');
    try { await revokeShareLinkAction(boardId); setToken(null); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not turn off the link'); }
    setBusy(false);
  }

  return (
    <div className={styles.linkSection}>
      <div className={styles.linkIcon}>
        <LinkIcon size={16} />
      </div>
      <div className={`${styles.linkContent} ${token ? styles.linkActive : ''}`}>
        {!isAdmin ? (
          <span className={styles.linkTitle}>Only board admins can create a public view-only link.</span>
        ) : token ? (
          <>
            <span className={styles.linkTitle} style={{ flexBasis: '100%' }}>Anyone with this link can view the board (read only, no sign-in):</span>
            <input className="input" readOnly value={url} onFocus={(e) => e.target.select()} style={{ flex: 1, minWidth: 180, fontSize: 12 }} aria-label="Share link" />
            <button className={styles.createLink} onClick={() => copy(url)} disabled={busy}>
              {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
            </button>
            <button className={styles.createLink} onClick={revoke} disabled={busy} style={{ color: '#de350b' }}>Turn off</button>
          </>
        ) : (
          <>
            <span className={styles.linkTitle}>Share a read-only view with a link</span>
            <button className={styles.createLink} onClick={create} disabled={busy || token === undefined}>
              {busy ? 'Creating…' : 'Create link'}
            </button>
          </>
        )}
        {error && <span style={{ color: '#de350b', fontSize: 12, flexBasis: '100%' }}>{error}</span>}
      </div>
    </div>
  );
}

export default function ShareModal({ onClose }: Props) {
  const { data: session } = useSession();
  const { activeBoard, addMember, removeMember, dispatch } = useBoardContext();
  const [inviteText, setInviteText] = useState('');
  const [role, setRole] = useState<'Admin' | 'Member' | 'Guest'>('Member');
  const [activeTab, setActiveTab] = useState<'members' | 'requests'>('members');
  const isAdmin = !!activeBoard && activeBoard.members.find((m) => m.id === session?.user?.id)?.role === 'Admin';

  if (!activeBoard) return null;

  const handleShare = () => {
    const email = inviteText.trim();
    if (email) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        alert("Please enter a valid email address");
        return;
      }
      // Guest is stored as 'Member' locally but the server action handles role
      const memberRole: 'Admin' | 'Member' = role === 'Guest' ? 'Member' : role;
      addMember(activeBoard.id, email, memberRole);
      setInviteText('');
    }
  };

  const handleRoleChange = (memberId: string, newRole: 'Admin' | 'Member' | 'Guest' | 'Remove') => {
    if (newRole === 'Remove') {
      removeMember(activeBoard.id, memberId);
    } else {
      dispatch({ type: 'UPDATE_MEMBER_ROLE', boardId: activeBoard.id, memberId, role: newRole as 'Admin' | 'Member' });
    }
  };

  const filteredMembers = activeBoard.members.filter(m => session?.user?.id ? m.id !== session.user.id : true);

  return (
    <div className={styles.overlay} onClick={onClose}>
      <div className={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div className={styles.header}>
          <h2>Share board</h2>
          <button className={styles.closeBtn} onClick={onClose}>
            <X size={20} />
          </button>
        </div>

        <div className={styles.content}>
          <div className={styles.inviteSection}>
            <div className={styles.inputWrapper}>
              <input
                className={styles.input}
                placeholder="Email address or name"
                value={inviteText}
                onChange={(e) => setInviteText(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleShare()}
                autoFocus
              />
            </div>
            <select
              className={styles.roleSelect}
              value={role}
              onChange={(e) => setRole(e.target.value as 'Admin' | 'Member' | 'Guest')}
            >
              <option value="Member">Member — can edit</option>
              <option value="Admin">Admin — full access</option>
              <option value="Guest">Guest — read only</option>
            </select>
            <button className={styles.shareBtn} onClick={handleShare}>
              Share
            </button>
          </div>

          <ShareLinkSection boardId={activeBoard.id} isAdmin={isAdmin} />


          <div className={styles.tabs}>
            <button
              className={`${styles.tab} ${activeTab === 'members' ? styles.active : ''}`}
              onClick={() => setActiveTab('members')}
            >
              Board members <span className={styles.badge}>{filteredMembers.length + 1}</span>
            </button>
            <button
              className={`${styles.tab} ${activeTab === 'requests' ? styles.active : ''}`}
              onClick={() => setActiveTab('requests')}
            >
              Join requests
            </button>
          </div>

          {activeTab === 'members' && (
            <div className={styles.memberList}>
              {/* Current User */}
              <div className={styles.memberItem}>
                <div className={styles.memberInfo}>
                  <div className={styles.avatar} style={{ backgroundColor: '#6554C0' }}>
                    {session?.user?.name ? session.user.name.charAt(0).toUpperCase() : 'U'}
                  </div>
                  <div className={styles.memberDetails}>
                    <span className={styles.memberName}>{session?.user?.name || 'User'} (you)</span>
                    <span className={styles.memberUsername}>
                      {session?.user?.username ? `@${session.user.username}` : session?.user?.email || ''} • Board admin
                    </span>
                  </div>
                </div>
                <div className={styles.memberRole}>
                  Admin <ChevronDown size={14} />
                </div>
              </div>

              {/* Invited Members */}
              {filteredMembers.map((member) => (
                <div className={styles.memberItem} key={member.id}>
                  <div className={styles.memberInfo}>
                    <div className={styles.avatar} style={{ backgroundColor: member.color }}>
                      {getInitials(member.name)}
                    </div>
                    <div className={styles.memberDetails}>
                      <span className={styles.memberName}>
                        {member.name}
                        {member.status === 'pending' && (
                          <span style={{ fontSize: 11, color: 'var(--text-secondary)', marginLeft: 8, padding: '2px 6px', background: 'var(--bg-surface)', borderRadius: 10, border: '1px solid var(--border-subtle)' }}>
                            Requested
                          </span>
                        )}
                      </span>
                      <span className={styles.memberUsername}>@{member.name.split('@')[0].toLowerCase().replace(/\s+/g, '')}</span>
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                    {/* Role badge */}
                    <span style={{
                      fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 10, textTransform: 'uppercase', letterSpacing: '0.5px',
                      background: (member.role as string) === 'Admin' ? 'rgba(101,84,192,0.15)' : (member.role as string) === 'Guest' ? 'rgba(139,148,158,0.15)' : 'rgba(0,82,204,0.12)',
                      color: (member.role as string) === 'Admin' ? '#6554C0' : (member.role as string) === 'Guest' ? '#8B949E' : '#0052CC',
                    }}>
                      {member.role || 'Member'}
                    </span>
                    <select
                      className={styles.roleSelect}
                      style={{ padding: '4px 8px', height: 'auto' }}
                      value={member.role || 'Member'}
                      onChange={(e) => handleRoleChange(member.id, e.target.value as 'Admin' | 'Member' | 'Guest' | 'Remove')}
                    >
                      <option value="Admin">Admin</option>
                      <option value="Member">Member</option>
                      <option value="Guest">Guest (read only)</option>
                      <option value="Remove">Remove from board</option>
                    </select>
                  </div>
                </div>
              ))}
            </div>
          )}
          
          {activeTab === 'requests' && (
            <div style={{ color: 'var(--text-secondary)', fontSize: 14, textAlign: 'center', padding: '20px 0' }}>
              No pending requests.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
