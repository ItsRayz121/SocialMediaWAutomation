import { Hammer } from 'lucide-react';

export function Soon({ title }: { title: string }) {
  return (
    <>
      <div className="page-head"><h1>{title}</h1></div>
      <div className="panel empty"><Hammer aria-hidden /><p>Coming in a later phase.</p></div>
    </>
  );
}
