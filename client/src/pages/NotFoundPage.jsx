import { Link } from 'react-router-dom';
import { FileQuestion } from 'lucide-react';

export default function NotFoundPage() {
  return (
    <main className="not-found-page">
      <div className="not-found-card">
        <FileQuestion size={36} className="not-found-icon" aria-hidden="true" />
        <h1>Page not found</h1>
        <p>The DocPulse route you requested does not exist.</p>
        <Link to="/workspace" className="btn btn-primary">
          Back to Q&amp;A Workspace
        </Link>
      </div>
    </main>
  );
}
