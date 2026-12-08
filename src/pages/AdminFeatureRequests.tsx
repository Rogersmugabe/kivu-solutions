import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Lightbulb } from 'lucide-react';
import { useAction } from '@/data/hooks';
import { Badge, Button, Card, Dialog, EmptyState, Field, Notice, Segmented, Select, Spinner, Textarea } from '@/components/ui';
import { REQUEST_KIND, REQUEST_STATUS, type FeatureRequest, type FeatureRequestStatus } from '@/lib/featureRequests';
import { formatDateTime } from '@/lib/format';
import { isMissingTable, rpc, supabase } from '@/lib/supabase';

/** Platform admin: feature requests from Kivu Pro shops, with a status and a reply for each.
 *  Only Platinum Tech reads every shop's requests (RLS) and only it can reply (kivu_reply_feature_request). */
export function AdminFeatureRequests({ shopNames }: { shopNames: Map<string, string> }) {
  const [show, setShow] = useState<'open' | 'all'>('open');
  const [editing, setEditing] = useState<FeatureRequest | null>(null);
  const [status, setStatus] = useState<FeatureRequestStatus>('new');
  const [reply, setReply] = useState('');

  const list = useQuery({
    queryKey: ['feature_requests', 'admin'],
    queryFn: async () => {
      const { data, error } = await supabase.from('feature_requests').select('*').order('created_at', { ascending: false }).limit(500);
      if (error && isMissingTable(error)) return null;
      if (error) throw error;
      return (data ?? []) as FeatureRequest[];
    }
  });

  const save = useAction(async () => {
    if (!editing) return;
    await rpc('kivu_reply_feature_request', { p_id: editing.id, p_status: status, p_reply: reply.trim() || null });
  }, { invalidate: ['feature_requests'], success: 'Reply saved. The shop sees it on its Ask for features page.' });

  function open(r: FeatureRequest) {
    setEditing(r); setStatus(r.status); setReply(r.platform_reply ?? '');
  }

  const all = list.data ?? [];
  const shown = show === 'open' ? all.filter(r => r.status !== 'done' && r.status !== 'declined') : all;

  return (
    <Card className="mt-4" bodyClassName="p-0" title="Feature requests" description="Sent by Kivu Pro shops from their Ask for features page."
      actions={<Segmented label="Show" value={show} onChange={setShow} options={[{ value: 'open', label: 'Open' }, { value: 'all', label: 'All' }]} />}>
      {list.isLoading ? <Spinner /> : list.data === null ? (
        <div className="p-5"><Notice tone="warn">Run supabase/migrations/007_feature_requests.sql to turn on feature requests.</Notice></div>
      ) : list.error ? (
        <div className="p-5"><Notice tone="bad">{(list.error as Error).message}</Notice></div>
      ) : !shown.length ? <EmptyState icon={<Lightbulb />} title={show === 'open' ? 'No open requests' : 'No requests yet'} /> : (
        <ul className="divide-y divide-zinc-100">
          {shown.map(r => (
            <li key={r.id} className="flex items-start justify-between gap-3 p-4">
              <div className="min-w-0">
                <p className="font-medium">{r.title}</p>
                <p className="mt-0.5 text-xs text-zinc-500">{shopNames.get(r.shop_id) ?? 'Shop'} · {REQUEST_KIND[r.kind] ?? 'Request'} · {formatDateTime(r.created_at)}</p>
                {r.details && <p className="mt-1 line-clamp-2 text-sm text-zinc-600">{r.details}</p>}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-2">
                <Badge tone={REQUEST_STATUS[r.status]?.tone ?? 'neutral'}>{REQUEST_STATUS[r.status]?.label ?? r.status}</Badge>
                <Button size="sm" variant="ghost" onClick={() => open(r)}>Reply</Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={!!editing} onClose={() => setEditing(null)} title={editing?.title ?? 'Request'}
        description={editing ? `${shopNames.get(editing.shop_id) ?? 'Shop'} · ${formatDateTime(editing.created_at)}` : undefined}
        footer={<><Button onClick={() => setEditing(null)}>Cancel</Button><Button variant="primary" type="submit" form="request-reply" loading={save.isPending}>Save</Button></>}>
        {editing && (
          <form id="request-reply" className="grid gap-4" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(undefined, { onSuccess: () => setEditing(null) }); }}>
            {editing.details && <p className="whitespace-pre-line rounded-lg bg-zinc-50 p-3 text-sm text-zinc-700">{editing.details}</p>}
            <Field label="Status">
              <Select value={status} onChange={e => setStatus(e.target.value as FeatureRequestStatus)}>
                {(Object.keys(REQUEST_STATUS) as FeatureRequestStatus[]).map(k => <option key={k} value={k}>{REQUEST_STATUS[k].label}</option>)}
              </Select>
            </Field>
            <Field label="Reply to the shop" hint="The owner sees this on their Ask for features page.">
              <Textarea value={reply} onChange={e => setReply(e.target.value)} rows={4} maxLength={4000} />
            </Field>
          </form>
        )}
      </Dialog>
    </Card>
  );
}
