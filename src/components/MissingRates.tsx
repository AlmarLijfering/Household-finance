import { Link } from 'react-router-dom';
import { missingRates, type Model } from '../lib/calc/model';

/** Warning above totals that include a currency without a stored exchange rate. */
export function MissingRates({ m }: { m: Model }) {
  const list = missingRates(m);
  if (!list.length) return null;
  const base = m.settings.baseCurrency;
  return (
    <div className="notice bad" role="status" style={{ marginBottom: 'var(--s4)' }}>
      <b>No exchange rate for {list.join(', ')}.</b> Totals in {base} now count {list.map((c) => `1 ${c} as 1 ${base}`).join(' and ')}, so they are wrong. <Link to="/settings/household">Add the rate</Link>
    </div>
  );
}
