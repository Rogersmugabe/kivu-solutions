/** "Ask for features" (Kivu Pro): requests a shop sends to Platinum Tech. supabase/migrations/007. */
export type FeatureRequestStatus = 'new' | 'planned' | 'in_progress' | 'done' | 'declined';
export type FeatureRequestKind = 'new_feature' | 'change';

export interface FeatureRequest {
  id: string;
  shop_id: string;
  created_by_name?: string | null;
  kind: FeatureRequestKind;
  title: string;
  details?: string | null;
  status: FeatureRequestStatus;
  platform_reply?: string | null;
  replied_at?: string | null;
  created_at: string;
}

export const REQUEST_STATUS: Record<FeatureRequestStatus, { label: string; tone: 'neutral' | 'info' | 'warn' | 'good' | 'bad' }> = {
  new: { label: 'Sent', tone: 'neutral' },
  planned: { label: 'Planned', tone: 'info' },
  in_progress: { label: 'Being built', tone: 'warn' },
  done: { label: 'Done', tone: 'good' },
  declined: { label: 'Not planned', tone: 'bad' }
};

export const REQUEST_KIND: Record<FeatureRequestKind, string> = { new_feature: 'New feature', change: 'Change something' };
