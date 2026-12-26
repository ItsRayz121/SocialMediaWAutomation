import { RotateCw } from 'lucide-react';
import { useUpdateReady } from '../lib/update';

export function UpdateBar() {
  if (!useUpdateReady()) return null;
  return (
    <div className="update-bar" role="status">
      <span>New version ready.</span>
      <button className="btn btn-quiet" onClick={() => location.reload()}><RotateCw aria-hidden />Update</button>
    </div>
  );
}
