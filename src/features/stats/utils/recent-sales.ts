import type { Dataset, Product } from '@/types/westend';

export type RecentSaleEvent = {
  id: string;
  date: string;
  product: Product | null;
  partner: string | null;
  amount: number;
};

const round = (n: number) => Math.round(n * 10000) / 10000;

/** Returns an ISO date (`YYYY-MM-DD`) `days` days ago (inclusive of today). */
export const cutoffDateIso = (days = 30, now = new Date()): string => {
  const d = new Date(now);
  d.setDate(d.getDate() - Math.max(0, days - 1));
  return d.toISOString().slice(0, 10);
};

/** Returns a copy of `dataset` containing only sales on or after `cutoff` (`YYYY-MM-DD`). */
export const filterDatasetSince = (
  dataset: Dataset,
  cutoff: string
): Dataset => {
  const products: Product[] = [];
  for (const product of dataset.products) {
    const recentSales = product.sales.filter((s) => s.date >= cutoff);
    if (recentSales.length === 0) continue;
    products.push({
      ...product,
      sales: recentSales,
    });
  }
  const otherSales = dataset.otherSales.filter((s) => s.date >= cutoff);
  return {
    ...dataset,
    products,
    otherSales,
  };
};

/** Collects a chronological list of sale events on or after `cutoff`. */
export const buildRecentFeed = (
  dataset: Dataset,
  cutoff: string
): {
  events: RecentSaleEvent[];
  totalRevenue: number;
  totalCount: number;
} => {
  const events: RecentSaleEvent[] = [];
  let totalRevenue = 0;

  for (const product of dataset.products) {
    for (let i = 0; i < product.sales.length; i++) {
      const s = product.sales[i];
      if (s.date < cutoff) continue;
      totalRevenue += s.amount;
      events.push({
        id: `${product.id}:${s.date}:${s.partner ?? ''}:${i}`,
        date: s.date,
        product,
        partner: s.partner,
        amount: s.amount,
      });
    }
  }

  for (let i = 0; i < dataset.otherSales.length; i++) {
    const s = dataset.otherSales[i];
    if (s.date < cutoff) continue;
    totalRevenue += s.amount;
    events.push({
      id: `other:${s.date}:${s.partner ?? ''}:${i}`,
      date: s.date,
      product: null,
      partner: s.partner,
      amount: s.amount,
    });
  }

  events.sort((a, b) => b.date.localeCompare(a.date) || b.amount - a.amount);

  return {
    events,
    totalRevenue: round(totalRevenue),
    totalCount: events.length,
  };
};
