import { lazy, Suspense, type ComponentProps } from 'react';

const ChartCanvas = lazy(() =>
  import('./ChartCanvas').then(({ EChart }) => ({ default: EChart }))
);

export function EChart(props: ComponentProps<typeof ChartCanvas>) {
  return (
    <Suspense fallback={<div aria-busy="true" className={props.className} style={{ height: props.height ?? 290 }} />}>
      <ChartCanvas {...props} />
    </Suspense>
  );
}
