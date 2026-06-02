import { cn } from '@/lib/utils';
import type { LucideIcon } from 'lucide-react';

interface StatCardProps {
  title: string;
  value: string | number;
  sub?: string;
  icon?: LucideIcon;
  color?: 'default' | 'green' | 'yellow' | 'red' | 'blue';
  className?: string;
}

const colorMap = {
  default: 'text-foreground',
  green:   'text-emerald-400',
  yellow:  'text-yellow-400',
  red:     'text-red-400',
  blue:    'text-blue-400',
};

export function StatCard({ title, value, sub, icon: Icon, color = 'default', className }: StatCardProps) {
  return (
    <div className={cn('rounded-lg border bg-card p-4 space-y-1', className)}>
      <div className="flex items-center gap-2 text-xs text-muted-foreground uppercase tracking-wide">
        {Icon && <Icon className="h-3.5 w-3.5" />}
        {title}
      </div>
      <div className={cn('text-2xl font-bold font-mono', colorMap[color])}>{value}</div>
      {sub && <div className="text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}
