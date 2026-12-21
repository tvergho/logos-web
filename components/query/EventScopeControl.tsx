import { EventScope, eventScopeOptions } from '../../lib/eventScope';
import styles from './styles.module.scss';

type EventScopeControlProps = {
  value: EventScope;
  onChange: (scope: EventScope) => void;
  disabled?: boolean;
};

/** All / Policy only / LD only selector. Only rendered when LD is enabled. */
const EventScopeControl = ({ value, onChange, disabled }: EventScopeControlProps) => (
  <div className={styles['event-scope']} role="radiogroup" aria-label="Event">
    {eventScopeOptions.map((option) => (
      <button
        key={option.value}
        type="button"
        role="radio"
        aria-checked={value === option.value}
        disabled={disabled}
        className={`${styles['event-option']} ${value === option.value ? styles['event-option-active'] : ''}`}
        onClick={() => { if (value !== option.value) onChange(option.value); }}
      >
        {option.label}
      </button>
    ))}
  </div>
);

export default EventScopeControl;
