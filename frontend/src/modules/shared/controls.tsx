import {forwardRef, useRef, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type InputHTMLAttributes, type RefObject} from 'react';
import {Button as BaseButton} from '@base-ui/react/button';
import {Input as BaseInput} from '@base-ui/react/input';
import {Toggle} from '@base-ui/react/toggle';
import {ToggleGroup} from '@base-ui/react/toggle-group';
import {ChevronLeft, ChevronRight, Search, X} from 'lucide-react';

type ControlStyle = {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'navigation' | 'bare';
  size?: 'default' | 'small' | 'icon';
  className?: string;
};

function buttonClass({variant = 'secondary', size = 'default', className = ''}: ControlStyle) {
  return `ui-button ui-button--${variant} ui-button--${size} ${className}`.trim();
}

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & ControlStyle>(
  function Button({variant, size, className, type = 'button', ...props}, ref) {
    return <BaseButton ref={ref} type={type} className={buttonClass({variant, size, className})} {...props}/>;
  },
);

// Downloads and navigation retain native link semantics and share the button appearance.
export function ActionLink({variant, size, className, ...props}: AnchorHTMLAttributes<HTMLAnchorElement> & ControlStyle) {
  return <a className={buttonClass({variant, size, className})} {...props}/>;
}

export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & {onValueChange?: (value: string) => void}>(
  function TextInput({className = '', ...props}, ref) {
    return <BaseInput ref={ref} className={`ui-input ${className}`.trim()} {...props}/>;
  },
);

export function SearchField({value, onValueChange, label, placeholder, inputRef}: {
  value: string; onValueChange: (value: string) => void; label: string; placeholder: string;
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  const localRef = useRef<HTMLInputElement>(null);
  const input = inputRef ?? localRef;
  function clear() {onValueChange(''); input.current?.focus();}
  return <div className="ui-search">
    <Search size={16} aria-hidden="true"/>
    <BaseInput ref={input} type="search" aria-label={label} placeholder={placeholder} value={value}
      onValueChange={onValueChange} onKeyDown={event => {if (event.key === 'Escape' && value) {event.preventDefault(); clear();}}}/>
    {value && <Button variant="ghost" size="icon" className="ui-search-clear" aria-label={`清除${label}`} onClick={clear}><X size={14}/></Button>}
  </div>;
}

export function SegmentedControl<Value extends string>({value, onValueChange, options, label}: {
  value: Value; onValueChange: (value: Value) => void; label: string;
  options: readonly {value: Value; label: string; count?: number}[];
}) {
  return <ToggleGroup className="ui-segmented" aria-label={label} value={[value]}
    onValueChange={values => {if (values.length) onValueChange(values[0]);}}>
    {options.map(option => <Toggle key={option.value} value={option.value} className="ui-segment"
      aria-label={option.count === undefined ? option.label : `${option.label}，${option.count} 项`}>
      {option.label}{option.count !== undefined && <span className="ui-segment-count" aria-hidden="true">{option.count}</span>}
    </Toggle>)}
  </ToggleGroup>;
}

export function Pagination({page, total, pageSize, onPageChange, label}: {
  page: number; total: number; pageSize: number; onPageChange: (page: number) => void; label: string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), pages);
  const items: (number | string)[] = pages <= 5 ? Array.from({length: pages}, (_, index) => index + 1)
    : current <= 3 ? [1, 2, 3, 'end-gap', pages]
    : current >= pages - 2 ? [1, 'start-gap', pages - 2, pages - 1, pages]
    : [1, 'start-gap', current, 'end-gap', pages];
  return <div className="ui-pagination">
    <span className="ui-pagination-summary" role="status">{total ? `${(current - 1) * pageSize + 1}–${Math.min(current * pageSize, total)}` : '0'} 条 / 共 {total} 条</span>
    <nav aria-label={label} className="ui-pagination-pages">
      <Button size="small" disabled={current === 1} onClick={() => onPageChange(current - 1)} aria-label="上一页">
        <ChevronLeft size={15}/><span className="ui-pagination-direction">上一页</span>
      </Button>
      {items.map(item => typeof item === 'number'
        ? <Button key={item} size="small" variant="ghost" className="ui-page-number" aria-label={`第 ${item} 页`}
          aria-current={item === current ? 'page' : undefined} onClick={() => onPageChange(item)}>{item}</Button>
        : <span key={item} className="ui-pagination-gap" aria-hidden="true">…</span>)}
      <Button size="small" disabled={current === pages} onClick={() => onPageChange(current + 1)} aria-label="下一页">
        <span className="ui-pagination-direction">下一页</span><ChevronRight size={15}/>
      </Button>
    </nav>
  </div>;
}
