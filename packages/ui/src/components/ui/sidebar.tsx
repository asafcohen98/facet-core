import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';

/*
 * shadcn/ui's Sidebar, trimmed to what a back office needs: the same parts, names, data-slots and
 * sidebar tokens, without collapse-to-icons, cookies or the mobile sheet. From `md` up it is a fixed
 * column beside the page; below `md` it sits on top and its menu scrolls sideways.
 */

function SidebarProvider({ className, style, ...props }: React.ComponentProps<'div'>) {
  return (
    <div data-slot="sidebar-wrapper" style={{ '--sidebar-width': '14.75rem', ...style } as React.CSSProperties}
      className={cn('min-h-svh md:grid md:grid-cols-[var(--sidebar-width)_minmax(0,1fr)]', className)} {...props} />
  );
}

function Sidebar({ className, ...props }: React.ComponentProps<'aside'>) {
  return (
    <aside data-slot="sidebar"
      className={cn('bg-sidebar text-sidebar-foreground border-sidebar-border flex flex-col gap-4 border-b p-3 md:sticky md:top-0 md:h-svh md:border-r md:border-b-0 md:p-4', className)} {...props} />
  );
}

function SidebarHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-header" className={cn('flex flex-col gap-3', className)} {...props} />;
}
function SidebarContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-content" className={cn('flex min-h-0 min-w-0 flex-col gap-2 md:flex-1 md:overflow-y-auto', className)} {...props} />;
}
function SidebarFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-footer" className={cn('border-sidebar-border grid gap-2 border-t pt-3 text-sm md:mt-auto', className)} {...props} />;
}
function SidebarGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-group" className={cn('relative flex w-full min-w-0 flex-col', className)} {...props} />;
}
function SidebarGroupLabel({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-group-label" className={cn('text-muted-foreground flex h-6 shrink-0 items-center px-1 text-xs', className)} {...props} />;
}

/** A hairline between groups of menu items, inside a SidebarMenu. Hidden where the menu scrolls sideways. */
function SidebarSeparator({ className, ...props }: React.ComponentProps<'li'>) {
  return <li data-slot="sidebar-separator" role="separator" aria-hidden className={cn('bg-sidebar-border mx-2.5 my-1.5 hidden h-px md:block', className)} {...props} />;
}

function SidebarMenu({ className, ...props }: React.ComponentProps<'ul'>) {
  return <ul data-slot="sidebar-menu" className={cn('flex w-full min-w-0 gap-1 overflow-x-auto md:flex-col md:overflow-visible', className)} {...props} />;
}
function SidebarMenuItem({ className, ...props }: React.ComponentProps<'li'>) {
  return <li data-slot="sidebar-menu-item" className={cn('group/menu-item relative shrink-0', className)} {...props} />;
}

const sidebarMenuButtonVariants = cva(
  'peer/menu-button text-muted-foreground ring-sidebar-ring hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground data-[active=true]:bg-sidebar-accent data-[active=true]:text-sidebar-accent-foreground flex w-full items-center gap-2.5 overflow-hidden rounded-md px-2.5 text-left text-sm whitespace-nowrap outline-hidden transition-colors focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50 data-[active=true]:font-medium [&>svg]:size-4 [&>svg]:shrink-0',
  {
    variants: { size: { default: 'h-9', sm: 'h-7 text-xs', lg: 'h-12' } },
    defaultVariants: { size: 'default' },
  },
);

function SidebarMenuButton({ asChild = false, isActive = false, size = 'default', className, ...props }: React.ComponentProps<'button'> & { asChild?: boolean; isActive?: boolean } & VariantProps<typeof sidebarMenuButtonVariants>) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp data-slot="sidebar-menu-button" data-size={size} data-active={isActive}
      {...(asChild ? {} : { type: 'button' as const })}
      className={cn(sidebarMenuButtonVariants({ size }), className)} {...props} />
  );
}
/** A count or state at the end of a menu button: put a Badge in it. */
function SidebarMenuBadge({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="sidebar-menu-badge" className={cn('ml-auto flex shrink-0 items-center', className)} {...props} />;
}

/** The page beside the sidebar. */
function SidebarInset({ className, ...props }: React.ComponentProps<'main'>) {
  return <main data-slot="sidebar-inset" className={cn('relative flex w-full min-w-0 flex-1 flex-col', className)} {...props} />;
}

export {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuBadge,
  SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarSeparator, sidebarMenuButtonVariants,
};
