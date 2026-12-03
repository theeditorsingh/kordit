'use client';
import { useState } from 'react';
import { SlidersHorizontal, Plus, Trash2, X, Settings2 } from 'lucide-react';
import type { Board, CustomFieldDef, CustomFieldOption, CustomFieldType, CustomFieldValue } from '@/types';
import { useBoardContext } from '@/context/BoardContext';
import { useBoardRole } from '@/hooks/useBoardRole';
import { useConfirm } from './ConfirmDialog';
import { createCustomFieldAction, deleteCustomFieldAction, updateCustomFieldAction } from '@/actions/boardActions';
import styles from './CardExtras.module.css';

const TYPES: { value: CustomFieldType; label: string }[] = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'date', label: 'Date' },
  { value: 'select', label: 'Dropdown' },
  { value: 'checkbox', label: 'Checkbox' },
];
const OPTION_COLORS = ['#0052CC', '#36B37E', '#FF991F', '#FF5630', '#6554C0', '#00B8D9', '#FFC400', '#8993A4'];

/** How a field value reads in a list or table cell */
export function formatFieldValue(field: CustomFieldDef, value: CustomFieldValue | undefined): string {
  if (value === undefined || value === null || value === '') return '';
  switch (field.type) {
    case 'select': return field.options.find((o) => o.id === value)?.label ?? '';
    case 'checkbox': return value ? '✓' : '';
    case 'date': {
      const d = new Date(String(value));
      return isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    }
    case 'number': return typeof value === 'number' ? value.toLocaleString() : String(value);
    default: return String(value);
  }
}

function toDateInput(value: CustomFieldValue | undefined) {
  if (!value) return '';
  const d = new Date(String(value));
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

interface Props {
  board: Board;
  values: Record<string, CustomFieldValue>;
  onChange: (values: Record<string, CustomFieldValue>) => void;
}

export default function CardFields({ board, values, onChange }: Props) {
  const { canEdit } = useBoardRole(board);
  const [managing, setManaging] = useState(false);
  const fields = board.customFields ?? [];

  function set(fieldId: string, value: CustomFieldValue) {
    const next = { ...values };
    if (value === null || value === '' || value === false) delete next[fieldId];
    else next[fieldId] = value;
    onChange(next);
  }

  if (fields.length === 0 && !canEdit) return null;

  return (
    <div className={styles.section}>
      <div className={styles.sectionHead}>
        <span><SlidersHorizontal size={14} /> Fields</span>
        {canEdit && (
          <button type="button" className={styles.linkBtn} onClick={() => setManaging((v) => !v)} aria-expanded={managing}>
            <Settings2 size={12} /> {managing ? 'Done' : fields.length ? 'Manage' : 'Add field'}
          </button>
        )}
      </div>

      {managing ? (
        <ManageFields board={board} />
      ) : fields.length === 0 ? (
        <p className={styles.muted}>Add fields like Story points, Client or Budget to every card on this board.</p>
      ) : (
        <div className={styles.fieldGrid}>
          {fields.map((field) => {
            const value = values[field.id];
            const id = `cf-${field.id}`;
            return (
              <FieldRow key={field.id} field={field} id={id}>
                {field.type === 'text' && (
                  <input id={id} className={`input ${styles.fieldInput}`} disabled={!canEdit} value={typeof value === 'string' ? value : ''} maxLength={1000}
                    onChange={(e) => set(field.id, e.target.value)} placeholder="Empty" />
                )}
                {field.type === 'number' && (
                  <input id={id} type="number" className={`input ${styles.fieldInput}`} disabled={!canEdit} value={typeof value === 'number' ? value : ''}
                    onChange={(e) => set(field.id, e.target.value === '' ? null : Number(e.target.value))} placeholder="Empty" />
                )}
                {field.type === 'date' && (
                  <input id={id} type="date" className={`input ${styles.fieldInput}`} disabled={!canEdit} value={toDateInput(value)}
                    onChange={(e) => set(field.id, e.target.value ? new Date(`${e.target.value}T00:00`).toISOString() : null)} />
                )}
                {field.type === 'select' && (
                  <select id={id} className={`input ${styles.fieldInput}`} disabled={!canEdit} value={typeof value === 'string' ? value : ''}
                    onChange={(e) => set(field.id, e.target.value || null)}
                    style={{ borderLeft: `4px solid ${field.options.find((o) => o.id === value)?.color ?? 'transparent'}` }}>
                    <option value="">—</option>
                    {field.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                )}
                {field.type === 'checkbox' && (
                  <input id={id} type="checkbox" disabled={!canEdit} checked={value === true}
                    onChange={(e) => set(field.id, e.target.checked)} style={{ width: 18, height: 18, justifySelf: 'start' }} />
                )}
              </FieldRow>
            );
          })}
        </div>
      )}
    </div>
  );
}

function FieldRow({ field, id, children }: { field: CustomFieldDef; id: string; children: React.ReactNode }) {
  return (
    <>
      <label htmlFor={id} className={styles.fieldName} title={field.name}>{field.name}</label>
      {children}
    </>
  );
}

/** Add, rename and remove the board's fields. Changes apply to every card. */
function ManageFields({ board }: { board: Board }) {
  const { dispatch, notifyError } = useBoardContext();
  const { isAdmin } = useBoardRole(board);
  const confirm = useConfirm();
  const fields = board.customFields ?? [];
  const [name, setName] = useState('');
  const [type, setType] = useState<CustomFieldType>('text');
  const [options, setOptions] = useState<CustomFieldOption[]>([]);
  const [optionText, setOptionText] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  const setFields = (next: CustomFieldDef[]) => dispatch({ type: 'UPDATE_BOARD', boardId: board.id, updates: { customFields: next } });

  function addOption() {
    const label = optionText.trim();
    if (!label || options.some((o) => o.label.toLowerCase() === label.toLowerCase())) return;
    setOptions([...options, { id: crypto.randomUUID(), label, color: OPTION_COLORS[options.length % OPTION_COLORS.length] }]);
    setOptionText('');
  }

  async function create() {
    if (!name.trim()) return;
    if (type === 'select' && options.length === 0) { notifyError('Add at least one choice for a dropdown.'); return; }
    setBusy(true);
    try {
      const field = await createCustomFieldAction(board.id, name, type, options);
      setFields([...fields, { id: field.id, name: field.name, type: field.type as CustomFieldType, options: Array.isArray(field.options) ? field.options as unknown as CustomFieldOption[] : [] }]);
      setName(''); setType('text'); setOptions([]); setOptionText('');
    } catch (e) {
      notifyError(e instanceof Error ? e.message : "Couldn't add the field.");
    } finally {
      setBusy(false);
    }
  }

  async function rename(field: CustomFieldDef, next: string) {
    const clean = next.trim();
    setEditing(null);
    if (!clean || clean === field.name) return;
    setFields(fields.map((f) => (f.id === field.id ? { ...f, name: clean } : f)));
    try { await updateCustomFieldAction(board.id, field.id, { name: clean }); }
    catch { notifyError("Couldn't rename the field."); setFields(fields); }
  }

  async function remove(field: CustomFieldDef) {
    if (!(await confirm(`Delete the "${field.name}" field? Its value is removed from every card on this board.`, { title: 'Delete field', confirmLabel: 'Delete field', danger: true }))) return;
    setFields(fields.filter((f) => f.id !== field.id));
    try { await deleteCustomFieldAction(board.id, field.id); }
    catch (e) { notifyError(e instanceof Error ? e.message : "Couldn't delete the field."); setFields(fields); }
  }

  return (
    <div>
      {fields.length > 0 && (
        <ul className={styles.manageList}>
          {fields.map((field) => (
            <li key={field.id} className={styles.manageItem}>
              {editing === field.id ? (
                <input
                  className="input"
                  style={{ flex: 1, fontSize: 13, padding: '3px 6px' }}
                  defaultValue={field.name}
                  autoFocus
                  maxLength={50}
                  onBlur={(e) => rename(field, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    if (e.key === 'Escape') { e.stopPropagation(); setEditing(null); }
                  }}
                />
              ) : (
                <button type="button" className={styles.relTitle} onClick={() => setEditing(field.id)} title="Rename">{field.name}</button>
              )}
              <span className={styles.typeTag}>{TYPES.find((t) => t.value === field.type)?.label}</span>
              {isAdmin && (
                <button type="button" className={`${styles.iconBtn} ${styles.iconBtnDanger}`} onClick={() => remove(field)} aria-label={`Delete field ${field.name}`} title="Delete field (admins)">
                  <Trash2 size={14} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className={styles.formStack}>
        <div style={{ display: 'flex', gap: 6 }}>
          <input className="input" style={{ flex: 1, fontSize: 13, padding: '5px 8px' }} placeholder="Field name, e.g. Story points" value={name} maxLength={50}
            onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && type !== 'select') create(); }} aria-label="New field name" />
          <select className="input" style={{ fontSize: 13, padding: '5px 8px' }} value={type} onChange={(e) => setType(e.target.value as CustomFieldType)} aria-label="Field type">
            {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </div>
        {type === 'select' && (
          <div>
            {options.map((o, i) => (
              <div key={o.id} className={styles.optionRow}>
                {OPTION_COLORS.slice(0, 6).map((c) => (
                  <button key={c} type="button" className={`${styles.swatch} ${o.color === c ? styles.swatchOn : ''}`} style={{ background: c }}
                    onClick={() => setOptions(options.map((x, j) => (j === i ? { ...x, color: c } : x)))} aria-label={`Colour ${c} for ${o.label}`} />
                ))}
                <span style={{ flex: 1, fontSize: 13 }}>{o.label}</span>
                <button type="button" className={styles.iconBtn} onClick={() => setOptions(options.filter((_, j) => j !== i))} aria-label={`Remove choice ${o.label}`}><X size={12} /></button>
              </div>
            ))}
            <div style={{ display: 'flex', gap: 6 }}>
              <input className="input" style={{ flex: 1, fontSize: 13, padding: '5px 8px' }} placeholder="Add a choice…" value={optionText} maxLength={50}
                onChange={(e) => setOptionText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addOption(); } }} aria-label="New choice" />
              <button type="button" className="btn btn-ghost btn-sm" onClick={addOption}><Plus size={13} /></button>
            </div>
          </div>
        )}
        <button type="button" className="btn btn-primary btn-sm" onClick={create} disabled={busy || !name.trim()} style={{ alignSelf: 'flex-start' }}>
          <Plus size={13} /> Add field
        </button>
      </div>
    </div>
  );
}
