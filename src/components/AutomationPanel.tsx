'use client';
import { useState, useEffect, useMemo } from 'react';
import { Automation, AutomationTrigger, AutomationAction, AutomationCondition, AutomationConfig, Board } from '@/types';
import { useBoardContext } from '@/context/BoardContext';
import {
  createAutomationAction, updateAutomationAction, deleteAutomationAction
} from '@/actions/boardActions';
import { Zap, Plus, Trash2, ToggleLeft, ToggleRight, X, ArrowRight } from 'lucide-react';
import styles from './AutomationPanel.module.css';

interface Props {
  boardId: string;
  onClose: () => void;
}

const TRIGGERS: { value: AutomationTrigger; label: string; description: string }[] = [
  { value: 'card_moved_to', label: 'Card moved to column', description: 'When a card enters a column' },
  { value: 'card_created', label: 'Card created', description: 'When a new card is added' },
  { value: 'card_completed', label: 'Card completed', description: 'When a card is marked complete' },
  { value: 'checklist_completed', label: 'Checklist completed', description: 'When every checklist item is done' },
  { value: 'label_added', label: 'Label added', description: 'When a card gets a label' },
  { value: 'card_assigned', label: 'Member assigned', description: 'When someone is assigned to a card' },
  { value: 'priority_changed', label: 'Priority changed', description: 'When a card’s priority changes' },
  { value: 'due_date_passed', label: 'Due date passed', description: 'When a card becomes overdue' },
];

const ACTIONS: { value: AutomationAction; label: string }[] = [
  { value: 'move_card', label: 'Move card to column' },
  { value: 'set_priority', label: 'Set priority' },
  { value: 'assign_member', label: 'Assign a member' },
  { value: 'add_label', label: 'Add a label' },
  { value: 'remove_label', label: 'Remove a label' },
  { value: 'set_due_date', label: 'Set due date' },
  { value: 'mark_complete', label: 'Mark card complete' },
  { value: 'complete_checklist', label: 'Tick all checklist items' },
  { value: 'add_comment', label: 'Add a comment' },
  { value: 'notify_member', label: 'Notify a member' },
];

const PRIORITIES = [
  { value: 'urgent', label: 'Urgent' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
  { value: 'none', label: 'No priority' },
];

/** A one-line, human description of a rule, e.g. “Card moved to Done → Assign Sam” */
function describe(auto: Automation, board: Board | null) {
  const col = (id: unknown) => board?.columns.find((c) => c.id === id)?.title;
  const member = (id: unknown) => board?.members.find((m) => m.id === id)?.name;
  const prio = (p: unknown) => PRIORITIES.find((x) => x.value === p)?.label;
  const c = auto.condition ?? {};
  const a = auto.actionConfig ?? {};

  let when = TRIGGERS.find((t) => t.value === auto.trigger)?.label ?? auto.trigger;
  if ((auto.trigger === 'card_moved_to' || auto.trigger === 'card_created') && col(c.columnId)) {
    when = auto.trigger === 'card_moved_to' ? `Card moved to ${col(c.columnId)}` : `Card created in ${col(c.columnId)}`;
  }
  if (auto.trigger === 'label_added' && c.labelName) when = `Label “${c.labelName}” added`;
  if (auto.trigger === 'card_assigned' && member(c.memberId)) when = `${member(c.memberId)} assigned`;
  if (auto.trigger === 'priority_changed' && prio(c.priority)) when = `Priority set to ${prio(c.priority)}`;

  let then = ACTIONS.find((x) => x.value === auto.action)?.label ?? auto.action;
  switch (auto.action) {
    case 'move_card': if (col(a.targetColumnId)) then = `Move to ${col(a.targetColumnId)}`; break;
    case 'set_priority': if (prio(a.priority)) then = `Set priority ${prio(a.priority)}`; break;
    case 'assign_member': if (member(a.memberId)) then = `Assign ${member(a.memberId)}`; break;
    case 'notify_member': if (member(a.memberId)) then = `Notify ${member(a.memberId)}`; break;
    case 'add_label': if (a.labelName) then = `Add label “${a.labelName}”`; break;
    case 'remove_label': if (a.labelName) then = `Remove label “${a.labelName}”`; break;
    case 'set_due_date': if (typeof a.daysFromNow === 'number') then = a.daysFromNow === 0 ? 'Due today' : `Due in ${a.daysFromNow} day${a.daysFromNow === 1 ? '' : 's'}`; break;
  }
  return { when, then };
}

export default function AutomationPanel({ boardId, onClose }: Props) {
  const { activeBoard } = useBoardContext();
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState('');

  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState<AutomationTrigger>('card_moved_to');
  const [conditionColId, setConditionColId] = useState('');
  const [conditionLabel, setConditionLabel] = useState('');
  const [conditionMember, setConditionMember] = useState('');
  const [conditionPriority, setConditionPriority] = useState('');
  const [action, setAction] = useState<AutomationAction>('move_card');
  const [targetColId, setTargetColId] = useState('');
  const [targetPriority, setTargetPriority] = useState('urgent');
  const [daysFromNow, setDaysFromNow] = useState(0);
  const [targetMember, setTargetMember] = useState('');
  const [labelName, setLabelName] = useState('');
  const [labelColor, setLabelColor] = useState('#0052CC');
  const [text, setText] = useState('');

  useEffect(() => {
    async function load() {
      try {
        const res = await fetch(`/api/automations?boardId=${encodeURIComponent(boardId)}`);
        if (res.ok) setAutomations(await res.json());
      } catch { /* ignore */ }
      finally { setLoading(false); }
    }
    load();
  }, [boardId]);

  const columns = activeBoard?.columns || [];
  const members = (activeBoard?.members || []).filter((m) => m.status !== 'pending');

  // Labels already used on this board, for suggestions
  const boardLabels = useMemo(() => {
    const seen = new Map<string, string>();
    for (const card of Object.values(activeBoard?.cards ?? {})) {
      for (const l of card.labels ?? []) if (l?.name && !seen.has(l.name.toLowerCase())) seen.set(l.name.toLowerCase(), l.name);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  }, [activeBoard?.cards]);

  // What the chosen action still needs before it can be saved
  const missing =
    (action === 'move_card' && !targetColId) ? 'Choose a column to move to.' :
    ((action === 'assign_member' || action === 'notify_member') && !targetMember) ? 'Choose a member.' :
    ((action === 'add_label' || action === 'remove_label') && !labelName.trim()) ? 'Enter a label name.' :
    (action === 'add_comment' && !text.trim()) ? 'Enter the comment text.' : '';

  async function handleCreate() {
    if (!name.trim() || missing) return;
    setError('');

    const condition: Record<string, string> = {};
    if ((trigger === 'card_moved_to' || trigger === 'card_created') && conditionColId) condition.columnId = conditionColId;
    if (trigger === 'label_added' && conditionLabel.trim()) condition.labelName = conditionLabel.trim();
    if (trigger === 'card_assigned' && conditionMember) condition.memberId = conditionMember;
    if (trigger === 'priority_changed' && conditionPriority) condition.priority = conditionPriority;

    const actionConfig: Record<string, string | number> = {};
    if (action === 'move_card') actionConfig.targetColumnId = targetColId;
    if (action === 'set_priority') actionConfig.priority = targetPriority;
    if (action === 'set_due_date') actionConfig.daysFromNow = daysFromNow;
    if (action === 'assign_member' || action === 'notify_member') actionConfig.memberId = targetMember;
    if (action === 'add_label' || action === 'remove_label') actionConfig.labelName = labelName.trim();
    if (action === 'add_label') actionConfig.labelColor = labelColor;
    if (action === 'add_comment' || (action === 'notify_member' && text.trim())) actionConfig.text = text.trim();

    try {
      const rawAuto = await createAutomationAction(boardId, name, trigger, condition, action, actionConfig);
      const auto: Automation = {
        id: rawAuto.id,
        name: rawAuto.name,
        isActive: rawAuto.isActive,
        trigger: rawAuto.trigger as AutomationTrigger,
        condition: rawAuto.condition as AutomationCondition,
        action: rawAuto.action as AutomationAction,
        actionConfig: rawAuto.actionConfig as AutomationConfig,
        boardId: rawAuto.boardId,
      };
      setAutomations(prev => [auto, ...prev]);
      resetForm();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the automation.');
    }
  }

  async function handleToggle(autoId: string, isActive: boolean) {
    try {
      await updateAutomationAction(boardId, autoId, { isActive: !isActive });
      setAutomations(prev => prev.map(a => a.id === autoId ? { ...a, isActive: !isActive } : a));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change the automation.');
    }
  }

  async function handleDelete(autoId: string) {
    try {
      await deleteAutomationAction(boardId, autoId);
      setAutomations(prev => prev.filter(a => a.id !== autoId));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete the automation.');
    }
  }

  function resetForm() {
    setShowForm(false);
    setError('');
    setName('');
    setTrigger('card_moved_to');
    setConditionColId('');
    setConditionLabel('');
    setConditionMember('');
    setConditionPriority('');
    setAction('move_card');
    setTargetColId('');
    setTargetPriority('urgent');
    setDaysFromNow(0);
    setTargetMember('');
    setLabelName('');
    setLabelColor('#0052CC');
    setText('');
  }

  const memberSelect = (value: string, onChange: (v: string) => void, anyLabel?: string) => (
    <select className={styles.select} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{anyLabel ?? 'Select member'}</option>
      {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
    </select>
  );

  return (
    <div className="modal-overlay animate-fade-in" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-box animate-scale-in" style={{ maxWidth: 540 }} role="dialog" aria-modal="true" aria-label="Automations">
        <div className={styles.header}>
          <div className={styles.headerLeft}>
            <Zap size={18} />
            <h2>Automations</h2>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>

        <div className={styles.body}>
          {loading ? (
            <div className={styles.loading}>Loading automations...</div>
          ) : (
            <>
              {automations.length === 0 && !showForm && (
                <div className={styles.empty}>
                  <Zap size={32} />
                  <p>No automations yet. Create one to automate repetitive tasks.</p>
                </div>
              )}

              {error && !showForm && <div style={{ color: '#de350b', fontSize: 13 }} role="alert">{error}</div>}

              {automations.map((auto) => {
                const { when, then } = describe(auto, activeBoard);
                return (
                  <div key={auto.id} className={styles.autoItem} style={{ opacity: auto.isActive ? 1 : 0.6 }}>
                    <div className={styles.autoInfo}>
                      <div className={styles.autoName}>{auto.name}</div>
                      <div className={styles.autoRule}>
                        <span className={styles.triggerBadge}>{when}</span>
                        <ArrowRight size={12} />
                        <span className={styles.actionBadge}>{then}</span>
                      </div>
                    </div>
                    <div className={styles.autoActions}>
                      <button
                        className={styles.toggleBtn}
                        onClick={() => handleToggle(auto.id, auto.isActive)}
                        title={auto.isActive ? 'Turn off' : 'Turn on'}
                        aria-label={auto.isActive ? `Turn off ${auto.name}` : `Turn on ${auto.name}`}
                        aria-pressed={auto.isActive}
                      >
                        {auto.isActive
                          ? <ToggleRight size={20} style={{ color: '#36B37E' }} />
                          : <ToggleLeft size={20} style={{ color: 'var(--text-muted)' }} />
                        }
                      </button>
                      <button className={styles.deleteBtn} onClick={() => handleDelete(auto.id)} aria-label={`Delete ${auto.name}`} title="Delete">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}

              {showForm ? (
                <div className={styles.form}>
                  <input
                    className="input"
                    placeholder="Automation name..."
                    value={name}
                    maxLength={100}
                    onChange={(e) => setName(e.target.value)}
                    autoFocus
                  />

                  <div className={styles.formRow}>
                    <label className={styles.label}>When</label>
                    <select className={styles.select} value={trigger} onChange={(e) => setTrigger(e.target.value as AutomationTrigger)}>
                      {TRIGGERS.map(t => <option key={t.value} value={t.value} title={t.description}>{t.label}</option>)}
                    </select>
                  </div>

                  {(trigger === 'card_moved_to' || trigger === 'card_created') && (
                    <div className={styles.formRow}>
                      <label className={styles.label}>Column</label>
                      <select className={styles.select} value={conditionColId} onChange={(e) => setConditionColId(e.target.value)}>
                        <option value="">Any column</option>
                        {columns.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
                      </select>
                    </div>
                  )}

                  {trigger === 'label_added' && (
                    <div className={styles.formRow}>
                      <label className={styles.label}>Label</label>
                      <input className="input" list="automation-labels" placeholder="Any label" value={conditionLabel} maxLength={50} onChange={(e) => setConditionLabel(e.target.value)} />
                    </div>
                  )}

                  {trigger === 'card_assigned' && (
                    <div className={styles.formRow}>
                      <label className={styles.label}>Member</label>
                      {memberSelect(conditionMember, setConditionMember, 'Anyone')}
                    </div>
                  )}

                  {trigger === 'priority_changed' && (
                    <div className={styles.formRow}>
                      <label className={styles.label}>Changed to</label>
                      <select className={styles.select} value={conditionPriority} onChange={(e) => setConditionPriority(e.target.value)}>
                        <option value="">Any priority</option>
                        {PRIORITIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                      </select>
                    </div>
                  )}

                  <div className={styles.formRow}>
                    <label className={styles.label}>Then</label>
                    <select className={styles.select} value={action} onChange={(e) => setAction(e.target.value as AutomationAction)}>
                      {ACTIONS.map(a => <option key={a.value} value={a.value}>{a.label}</option>)}
                    </select>
                  </div>

                  {action === 'move_card' && (
                    <div className={styles.formRow}>
                      <label className={styles.label}>To column</label>
                      <select className={styles.select} value={targetColId} onChange={(e) => setTargetColId(e.target.value)}>
                        <option value="">Select column</option>
                        {columns.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
                      </select>
                    </div>
                  )}

                  {action === 'set_priority' && (
                    <div className={styles.formRow}>
                      <label className={styles.label}>Priority</label>
                      <select className={styles.select} value={targetPriority} onChange={(e) => setTargetPriority(e.target.value)}>
                        {PRIORITIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                      </select>
                    </div>
                  )}

                  {action === 'set_due_date' && (
                    <div className={styles.formRow}>
                      <label className={styles.label}>Days from now</label>
                      <input
                        type="number"
                        className="input"
                        style={{ maxWidth: 100 }}
                        value={daysFromNow}
                        onChange={(e) => setDaysFromNow(Math.min(365, Math.max(0, parseInt(e.target.value) || 0)))}
                        min={0}
                        max={365}
                      />
                    </div>
                  )}

                  {(action === 'assign_member' || action === 'notify_member') && (
                    <div className={styles.formRow}>
                      <label className={styles.label}>Member</label>
                      {memberSelect(targetMember, setTargetMember)}
                    </div>
                  )}

                  {(action === 'add_label' || action === 'remove_label') && (
                    <div className={styles.formRow}>
                      <label className={styles.label}>Label</label>
                      <input className="input" list="automation-labels" placeholder="Label name" value={labelName} maxLength={50} onChange={(e) => setLabelName(e.target.value)} />
                      {action === 'add_label' && (
                        <input type="color" value={labelColor} onChange={(e) => setLabelColor(e.target.value)} aria-label="Label colour" style={{ width: 36, height: 32, padding: 0, border: 'none', background: 'none' }} />
                      )}
                    </div>
                  )}

                  {(action === 'add_comment' || action === 'notify_member') && (
                    <div className={styles.formRow}>
                      <label className={styles.label}>{action === 'add_comment' ? 'Comment' : 'Message'}</label>
                      <input
                        className="input"
                        placeholder={action === 'add_comment' ? 'e.g. Ready for review' : 'Optional message'}
                        value={text}
                        maxLength={1000}
                        onChange={(e) => setText(e.target.value)}
                      />
                    </div>
                  )}

                  <datalist id="automation-labels">
                    {boardLabels.map((l) => <option key={l} value={l} />)}
                  </datalist>

                  {(missing || error) && <div style={{ color: error ? '#de350b' : 'var(--text-muted)', fontSize: 12 }} role={error ? 'alert' : undefined}>{error || missing}</div>}

                  <div className={styles.formActions}>
                    <button className="btn btn-primary btn-sm" onClick={handleCreate} disabled={!name.trim() || !!missing}>Create</button>
                    <button className="btn btn-ghost btn-sm" onClick={resetForm}>Cancel</button>
                  </div>
                </div>
              ) : (
                <button className={styles.addBtn} onClick={() => setShowForm(true)}>
                  <Plus size={14} /> Create Automation
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
