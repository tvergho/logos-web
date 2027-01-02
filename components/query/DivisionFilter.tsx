import { useEffect, useRef, useState } from 'react';
import { divisionOptions } from '../../lib/constants';
import styles from './styles.module.scss';

type Props = {
  available: string[];
  divisions: string[];
  onDivisionSelect: (values: string[]) => Promise<boolean>;
};

const DivisionFilter = ({ available, divisions, onDivisionSelect }: Props) => {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState<string[] | null>(null);
  const options = divisionOptions.filter(({ value }) => available.includes(value));
  const selected = options.filter(({ value }) => (pending || divisions).includes(value));
  const names = selected.map(({ name }) => name);
  const summary = selected.length === divisionOptions.length
    ? 'All divisions' : names.map((name) => name.replace('High School', 'HS')).join(', ');

  useEffect(() => {
    if (!open) return undefined;
    const closeOutside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('keydown', escape);
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    return () => {
      document.removeEventListener('keydown', escape);
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
    };
  }, [open]);

  const toggle = async (value: string, checked: boolean) => {
    // A second click can arrive before Next finishes the first navigation.
    const next = options.filter((option) => (option.value === value ? checked : selected.includes(option)))
      .map((option) => option.value);
    if (!next.length) return;
    setPending(next);
    try {
      await onDivisionSelect(next);
    } finally {
      // A cancelled navigation must not discard a newer selection.
      setPending((current) => (current === next ? null : current));
    }
  };

  return (
    <div className={styles.division} ref={root}>
      <h6 id="division-label">DIVISION</h6>
      <button
        id="division-filter"
        ref={trigger}
        type="button"
        aria-labelledby="division-label division-summary"
        aria-expanded={open}
        aria-controls="division-options"
        onClick={() => setOpen(!open)}
      >
        <span id="division-summary">{summary || 'Select a division'}</span>
      </button>
      <div id="division-options" role="group" aria-labelledby="division-label" hidden={!open} className={styles.divisionOptions}>
        {options.map((option) => {
          const checked = selected.includes(option);
          const last = checked && selected.length === 1;
          return (
            <label key={option.value} htmlFor={`division-${option.value}`}>
              <input
                id={`division-${option.value}`}
                type="checkbox"
                value={option.value}
                checked={checked}
                aria-disabled={last}
                aria-describedby={last ? 'division-minimum' : undefined}
                onChange={(e) => toggle(option.value, e.target.checked)}
              />
              {option.name}
            </label>
          );
        })}
        {selected.length === 1 && <small id="division-minimum">Keep at least one division selected.</small>}
      </div>
    </div>
  );
};

export default DivisionFilter;
