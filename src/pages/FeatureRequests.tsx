import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Lightbulb, MessageSquareReply, Send } from 'lucide-react';
import { useShop } from '@/auth/AuthProvider';
import { useAction } from '@/data/hooks';
import { Badge, Button, Card, EmptyState, Field, Input, Notice, PageHeader, Segmented, Spinner, Textarea } from '@/components/ui';
import { REQUEST_KIND, REQUEST_STATUS, type FeatureRequest, type FeatureRequestKind } from '@/lib/featureRequests';
import { formatDateTime } from '@/lib/format';
import { isMissingTable, rpc, supabase } from '@/lib/supabase';

/** Kivu Pro: the owner asks Platinum Tech for a new feature or a change, and follows the answer.
 *  The plan check is in the database (kivu_submit_feature_request), not only here. */
export default function FeatureRequests() {
  const { shop } = useShop();
  const list = useQuery({
    queryKey: ['feature_requests', shop.id],
    queryFn: async () => {
      const { data, error } = await supabase.from('feature_requests').select('*').eq('shop_id', shop.id).order('created_at', { ascending: false }).limit(200);
      if (error && isMissingTable(error)) return null; // migration 007 not run yet
      if (error) throw error;
      return (data ?? []) as FeatureRequest[];
    }
  });
  const notReady = list.data === null;

  const [kind, setKind] = useState<FeatureRequestKind>('new_feature');
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');

  const send = useAction(async () => {
    if (title.trim().length < 3) throw new Error('Give your request a short title.');
    await rpc('kivu_submit_feature_request', { p_title: title.trim(), p_details: details.trim() || null, p_kind: kind });
  }, { invalidate: ['feature_requests'], success: 'Request sent to Platinum Tech' });

  function submit(e: FormEvent) {
    e.preventDefault();
    send.mutate(undefined, { onSuccess: () => { setTitle(''); setDetails(''); setKind('new_feature'); } });
  }

  const requests = list.data ?? [];

  return (
    <>
      <PageHeader title="Ask for features" description="Part of Kivu Pro: tell Platinum Tech what Kivu should do for your business, and follow the answer here." />

      {notReady && (
        <Notice tone="warn" className="mb-4">
          Requests cannot be sent yet: the database update for this page (supabase/migrations/007) has not been run. Platinum Tech needs to run it.
        </Notice>
      )}

      <div className="grid gap-4 lg:grid-cols-5">
        <Card title="New request" className="lg:col-span-2" bodyClassName="p-5">
          <form className="grid gap-4" onSubmit={submit}>
            <Field label="What is it?">
              <Segmented label="Request type" value={kind} onChange={setKind}
                options={[{ value: 'new_feature', label: 'New feature' }, { value: 'change', label: 'A change' }]} />
            </Field>
            <Field label="Title" hint="One line, for example: Print the bar's MoMo number on receipts.">
              <Input value={title} onChange={e => setTitle(e.target.value)} maxLength={120} required disabled={notReady} />
            </Field>
            <Field label="Details" hint="Who will use it, and what should happen. Optional.">
              <Textarea value={details} onChange={e => setDetails(e.target.value)} maxLength={4000} rows={5} disabled={notReady} />
            </Field>
            <Button type="submit" variant="primary" icon={<Send />} loading={send.isPending} disabled={notReady}>Send to Platinum Tech</Button>
          </form>
        </Card>

        <Card title="Your requests" description="Platinum Tech replies here and updates the status." className="lg:col-span-3" bodyClassName="p-0">
          {list.isLoading ? <Spinner /> : !requests.length ? (
            <EmptyState icon={<Lightbulb />} title="No requests yet" description="Requests you send appear here with Platinum Tech's answer." />
          ) : (
            <ul className="divide-y divide-zinc-100">
              {requests.map(r => (
                <li key={r.id} className="p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium">{r.title}</p>
                      <p className="mt-0.5 text-xs text-zinc-500">{REQUEST_KIND[r.kind] ?? 'Request'} · {formatDateTime(r.created_at)}{r.created_by_name ? ` · ${r.created_by_name}` : ''}</p>
                    </div>
                    <Badge tone={REQUEST_STATUS[r.status]?.tone ?? 'neutral'} className="shrink-0">{REQUEST_STATUS[r.status]?.label ?? r.status}</Badge>
                  </div>
                  {r.details && <p className="mt-2 whitespace-pre-line text-sm text-zinc-700">{r.details}</p>}
                  {r.platform_reply && (
                    <div className="mt-3 flex gap-2 rounded-lg bg-zinc-50 p-3 text-sm">
                      <MessageSquareReply className="mt-0.5 size-4 shrink-0 text-zinc-500" />
                      <div>
                        <p className="text-xs font-medium text-zinc-500">Platinum Tech{r.replied_at ? ` · ${formatDateTime(r.replied_at)}` : ''}</p>
                        <p className="mt-0.5 whitespace-pre-line text-zinc-800">{r.platform_reply}</p>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
