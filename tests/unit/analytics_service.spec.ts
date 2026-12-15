import { test, expect } from '@playwright/test';
import { BetaAnalyticsDataClient } from '@google-analytics/data';

import { Analytics } from '../../src/backend/services/analytics_service';
import { fakeServiceAccountBase64 } from './helpers/fake_google_credentials';

/**
 * Characterization tests for the Analytics feature. They construct the real
 * BetaAnalyticsDataClient (so a google-gax or @google-analytics/data upgrade
 * that breaks construction fails here) and stub only `runReport`.
 */

type ReportRequest = {
  property: string;
  metrics: Array<{ name: string }>;
  dimensions: Array<{ name: string }>;
  dateRanges: Array<{ startDate: string; endDate: string }>;
  dimensionFilter: any;
};

const config = { propertyId: '12345', streams: ['App A', 'App B'] };

function analyticsWith(respond: (req: ReportRequest) => number[]) {
  const analytics = new Analytics(config);
  const requests: ReportRequest[] = [];
  (analytics as any).client.runReport = async (req: ReportRequest) => {
    requests.push(req);
    const rows = respond(req).map((value) => ({
      metricValues: [{ value: String(value) }],
    }));
    return [{ rows }];
  };
  return { analytics, requests };
}

test.describe('Analytics', () => {
  test.beforeAll(() => {
    process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON = fakeServiceAccountBase64();
  });

  test('constructs a real BetaAnalyticsDataClient from the encoded credentials', () => {
    const analytics = new Analytics(config);
    expect((analytics as any).client).toBeInstanceOf(BetaAnalyticsDataClient);
    expect(typeof (analytics as any).client.runReport).toBe('function');
  });

  test('throws a clear error when the credentials variable is missing', () => {
    const saved = process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON;
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON;
    try {
      expect(() => new Analytics(config)).toThrow(/GOOGLE_APPLICATION_CREDENTIALS_JSON/);
    } finally {
      process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON = saved;
    }
  });

  test('report returns the three metrics, summing rows across streams', async () => {
    const { analytics } = analyticsWith((req) => {
      const current = req.dateRanges[0].startDate === '30daysAgo';
      // two stream rows per query
      return current ? [3, 4] : [1, 1];
    });

    const report = await analytics.report('chapter_complete');

    expect(report).toEqual([
      { name: 'New Users', stat: 7, previousStat: 2 },
      { name: 'Monthly Active Users', stat: 7, previousStat: 2 },
      { name: 'Sessions Completed', stat: 7, previousStat: 2 },
    ]);
  });

  test('report queries current and previous periods for each metric on the property', async () => {
    const { analytics, requests } = analyticsWith(() => [0]);

    await analytics.report('chapter_complete');

    expect(requests).toHaveLength(6);
    expect(new Set(requests.map((r) => r.property))).toEqual(
      new Set(['properties/12345']),
    );
    expect(new Set(requests.map((r) => r.metrics[0].name))).toEqual(
      new Set(['newUsers', 'activeUsers', 'eventCount']),
    );
    expect(new Set(requests.map((r) => r.dateRanges[0].startDate))).toEqual(
      new Set(['30daysAgo', '60daysAgo']),
    );
  });

  test('report filters session completion by the chapter event name', async () => {
    const { analytics, requests } = analyticsWith(() => [0]);

    await analytics.report('chapter_complete');

    const eventCount = requests.find((r) => r.metrics[0].name === 'eventCount')!;
    const filters = eventCount.dimensionFilter.andGroup.expressions.map(
      (e: any) => e.filter,
    );
    expect(filters).toContainEqual({
      fieldName: 'eventName',
      stringFilter: { value: 'chapter_complete' },
    });
    expect(filters).toContainEqual({
      fieldName: 'streamName',
      inListFilter: { values: config.streams },
    });
  });

  test('report treats missing rows and values as zero', async () => {
    const analytics = new Analytics(config);
    (analytics as any).client.runReport = async () => [{}];

    const report = await analytics.report('chapter_complete');

    expect(report.map((m) => [m.stat, m.previousStat])).toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
  });

  test('getInvitationStats returns impressions and clicks for the invitation and language', async () => {
    const { analytics, requests } = analyticsWith((req) => {
      const eventFilter = req.dimensionFilter.andGroup.expressions.find(
        (e: any) => e.filter.fieldName === 'eventName',
      ).filter;
      return eventFilter.stringFilter.value === 'promotion_impression' ? [10, 5] : [2];
    });

    const stats = await analytics.getInvitationStats(42, 'fr');

    expect(stats).toEqual({ impressions: 15, clicks: 2 });
    expect(requests).toHaveLength(2);
    for (const req of requests) {
      const filters = req.dimensionFilter.andGroup.expressions.map((e: any) => e.filter);
      expect(filters).toContainEqual({
        fieldName: 'customEvent:invitation_id',
        stringFilter: { value: '42' },
      });
      expect(filters).toContainEqual({
        fieldName: 'customEvent:language',
        stringFilter: { value: 'fr', caseSensitive: false },
      });
      expect(req.dimensions.map((d) => d.name)).toEqual([
        'streamName',
        'customEvent:invitation_id',
        'customEvent:language',
      ]);
    }
  });
});
