import {Check, ChevronDown, ChevronUp} from 'lucide-react';
import {Select} from '@base-ui/react/select';
import './filter-select.css';

export type FilterOption = {value: string; label: string; description?: string};

type FilterSelectProps = {
  label: string;
  ariaLabel: string;
  value: string;
  options: FilterOption[];
  onValueChange: (value: string) => void;
  active?: boolean;
};

export function FilterSelect({label, ariaLabel, value, options, onValueChange, active = false}: FilterSelectProps) {
  return <Select.Root value={value} items={options} modal={false}
    onValueChange={next => {if (next !== null) onValueChange(next);}}>
    <Select.Trigger className="filter-select-trigger" aria-label={ariaLabel} data-active={active}>
      <span className="filter-select-value"><Select.Value/></span>
      <Select.Icon className="filter-select-chevron"><ChevronDown size={15}/></Select.Icon>
    </Select.Trigger>
    <Select.Portal>
      <Select.Positioner className="filter-select-positioner" sideOffset={4} align="start" collisionPadding={12} alignItemWithTrigger={false}>
      <Select.Popup className="filter-select-content">
        <Select.ScrollUpArrow className="filter-select-scroll up"><ChevronUp size={14}/></Select.ScrollUpArrow>
        <Select.List className="filter-select-viewport" aria-label={ariaLabel}>
          <Select.Group>
            <Select.GroupLabel className="sr-only">{label}</Select.GroupLabel>
            {options.map(option => <Select.Item key={option.value} value={option.value}
              label={option.label} className="filter-select-option">
              <Select.ItemIndicator className="filter-select-check"><Check size={15}/></Select.ItemIndicator>
              <Select.ItemText>{option.label}</Select.ItemText>
              {option.description && <span className="filter-select-description">{option.description}</span>}
            </Select.Item>)}
          </Select.Group>
        </Select.List>
        <Select.ScrollDownArrow className="filter-select-scroll down"><ChevronDown size={14}/></Select.ScrollDownArrow>
      </Select.Popup>
      </Select.Positioner>
    </Select.Portal>
  </Select.Root>;
}

export const ALL_CURRENCIES = '全部币种';
const currencyNames: Record<string, string> = {USD: '美元', HKD: '港元', EUR: '欧元'};

export function CurrencyFilter({value, onValueChange, currencies, ariaLabel}: {
  value: string; onValueChange: (value: string) => void; currencies: string[]; ariaLabel: string;
}) {
  return <FilterSelect label="币种" ariaLabel={ariaLabel} value={value} onValueChange={onValueChange}
    active={value !== ALL_CURRENCIES} options={[
      {value: ALL_CURRENCIES, label: ALL_CURRENCIES},
      ...currencies.map(currency => ({value: currency, label: currency, description: currencyNames[currency]})),
    ]}/>;
}
