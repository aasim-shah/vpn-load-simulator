import { cn } from '@/lib/utils';
import type { Grading } from '@/types';
import { Progress } from './ui/progress';

const GRADE_COLORS = {
  A: 'text-emerald-400 border-emerald-500 bg-emerald-950',
  B: 'text-green-400 border-green-500 bg-green-950',
  C: 'text-yellow-400 border-yellow-500 bg-yellow-950',
  D: 'text-orange-400 border-orange-500 bg-orange-950',
  F: 'text-red-400 border-red-500 bg-red-950',
};

const GONOGO_STYLES = {
  'GO':          'text-emerald-400 bg-emerald-950/60 border-emerald-700',
  'CONDITIONAL': 'text-yellow-400 bg-yellow-950/60 border-yellow-700',
  'NO-GO':       'text-red-400 bg-red-950/60 border-red-700',
};

const GAMING_STYLES: Record<string, string> = {
  excellent: 'text-emerald-400',
  good:      'text-green-400',
  marginal:  'text-yellow-400',
  poor:      'text-red-400',
  unknown:   'text-muted-foreground',
};

interface Props {
  grading: Grading;
  compact?: boolean;
}

export function GradeDisplay({ grading, compact = false }: Props) {
  const { grade, score, goNoGo, breakdown, gamingSuitability } = grading;
  const gradeStyle = GRADE_COLORS[grade] ?? GRADE_COLORS.F;
  const goStyle    = GONOGO_STYLES[goNoGo] ?? GONOGO_STYLES['NO-GO'];
  const gamingStyle = gamingSuitability ? (GAMING_STYLES[gamingSuitability.tier] ?? GAMING_STYLES.unknown) : '';

  if (compact) {
    return (
      <div className="flex items-center gap-2">
        <span className={cn('text-2xl font-black border rounded px-2 py-0.5', gradeStyle)}>{grade}</span>
        <span className="text-muted-foreground text-sm">{score}/100</span>
        <span className={cn('text-xs font-semibold border rounded px-2 py-0.5', goStyle)}>{goNoGo}</span>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Grade + Go/No-Go header */}
      <div className="flex items-center gap-4 flex-wrap">
        <div className={cn('text-5xl font-black border-2 rounded-xl px-4 py-2 leading-none', gradeStyle)}>
          {grade}
        </div>
        <div className="space-y-1">
          <div className="text-2xl font-bold text-foreground">{score} / 100</div>
          <div className={cn('inline-block text-sm font-bold border rounded-full px-3 py-1 tracking-wide', goStyle)}>
            {goNoGo}
          </div>
        </div>
        {gamingSuitability && (
          <div className={cn('ml-auto text-right', gamingStyle)}>
            <div className="text-xs text-muted-foreground mb-0.5">Gaming</div>
            <div className="text-sm font-semibold uppercase tracking-wide">{gamingSuitability.tier}</div>
            <div className="text-xs text-muted-foreground max-w-[200px] text-right">{gamingSuitability.label}</div>
          </div>
        )}
      </div>

      {/* Score breakdown */}
      <div className="space-y-2">
        {Object.entries(breakdown).map(([key, dim]) => (
          <div key={key} className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-muted-foreground capitalize">{key}</span>
              <span className="font-mono text-foreground">{dim.points}/{dim.max}</span>
            </div>
            <Progress
              value={(dim.points / dim.max) * 100}
              className="h-1.5"
              indicatorClassName={
                dim.points / dim.max >= 0.8 ? 'bg-emerald-500' :
                dim.points / dim.max >= 0.6 ? 'bg-yellow-500' : 'bg-red-500'
              }
            />
            <div className="text-xs text-muted-foreground">{dim.label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
