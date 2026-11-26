import React from 'react';
import { defaultTheme, Provider } from '@adobe/react-spectrum';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { IrisGridModel, IrisGridViewState } from '@deephaven/iris-grid';
import { TickHeatmapPage } from './TickHeatmapPage';
import { TickTracker } from './TickTracker';

function renderPage(tracker: TickTracker | null) {
  const model = {
    columns: [{ name: 'Sym' }, { name: 'Price' }],
    viewportData: { offset: 0, rows: [] },
    __tickHeatmapTracker: tracker,
  } as unknown as IrisGridModel;
  return render(
    <Provider theme={defaultTheme}>
      <TickHeatmapPage
        model={model}
        viewState={{} as IrisGridViewState}
        onBack={jest.fn()}
      />
    </Provider>
  );
}

describe('TickHeatmapPage', () => {
  it('shows only the switch until the heatmap is turned on', () => {
    const tracker = new TickTracker();
    renderPage(tracker);
    expect(screen.queryByText('Row identity')).toBeNull();

    act(() => {
      fireEvent.click(screen.getByLabelText('Highlight changes'));
    });

    expect(tracker.settings.enabled).toBe(true);
    expect(screen.getByText('Row identity')).toBeInTheDocument();
    expect(screen.getByText('Table activity')).toBeInTheDocument();
  });

  it('applies settings to the tracker', () => {
    const tracker = new TickTracker({ enabled: true });
    renderPage(tracker);

    act(() => {
      fireEvent.click(screen.getByLabelText('Whole rows'));
    });
    act(() => {
      fireEvent.click(screen.getByLabelText('Sym'));
    });

    expect(tracker.settings.mode).toBe('rows');
    expect(tracker.settings.keyColumns).toEqual(['Sym']);
  });

  it('explains when the table has no heatmap', () => {
    renderPage(null);
    expect(screen.getByText(/not available/)).toBeInTheDocument();
  });
});
