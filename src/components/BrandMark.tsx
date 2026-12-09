import { cx } from '@/components/ui';

/** The KIVU PLATINUM SOLUTIONS Ltd logo symbol: the K printed on a till receipt (brand/kivu-mark.svg). */
export function BrandMark({ className }: { className?: string }) {
  return <img src={`${import.meta.env.BASE_URL}icons/kivu-mark.svg`} alt="" aria-hidden className={cx('w-auto shrink-0 select-none', className)} draggable={false} />;
}
