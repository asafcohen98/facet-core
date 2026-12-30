import * as React from 'react';
import { ChevronDownIcon } from 'lucide-react';
import { cn } from '../../lib/utils';

/**
 * shadcn/ui's NativeSelect: the browser's own picker, styled like Input. Used everywhere a choice is a
 * plain list, because it works in narrow agent frames, on phones and with keyboard and screen readers.
 * `size="sm"` and `width="fit"` suit table cells and toolbars.
 */
function NativeSelect({ className, children, size = 'default', width = 'full', ...props }: Omit<React.ComponentProps<'select'>, 'size' | 'width'> & {
  size?: 'sm' | 'default';
  /** `full` fills its container (forms, sidebars); `fit` sizes to the options (table cells, toolbars). */
  width?: 'full' | 'fit';
}) {
  return (
    <div data-slot="native-select-wrapper" data-width={width} className="group/native-select relative min-w-0 has-[select:disabled]:opacity-50 data-[width=fit]:w-fit data-[width=full]:w-full">
      <select data-slot="native-select" data-size={size}
        className={cn('border-input placeholder:text-muted-foreground flex w-full min-w-0 appearance-none rounded-md border bg-transparent py-1 pr-8 pl-3 text-base transition-[color,box-shadow] outline-none disabled:pointer-events-none disabled:cursor-not-allowed md:text-sm focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:border-destructive data-[size=default]:h-9 data-[size=sm]:h-8 data-[size=sm]:text-xs data-[size=sm]:md:text-xs [&>option]:bg-card', className)}
        {...props}>
        {children}
      </select>
      <ChevronDownIcon className="text-muted-foreground pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 select-none" aria-hidden />
    </div>
  );
}
function NativeSelectOption({ ...props }: React.ComponentProps<'option'>) {
  return <option data-slot="native-select-option" {...props} />;
}
export { NativeSelect, NativeSelectOption };
