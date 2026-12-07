// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api } from '@/api/client';
import { Button } from '@/components/ui/button';

export function FeedbackButton() {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [note, setNote] = useState('');

  const send = async () => {
    try {
      await api.post('/feedback', { message, page: pathname });
      setMessage('');
      setNote('Thank you, we read every message.');
    } catch {
      setNote('Could not send it. Please try again.');
    }
  };

  return (
    <div className="px-3 py-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setNote('');
        }}
        className="text-sm text-text-secondary hover:text-text-primary"
      >
        Feedback
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          <textarea
            aria-label="Your feedback"
            value={message}
            maxLength={1000}
            rows={3}
            onChange={(event) => setMessage(event.target.value)}
            className="w-full rounded border border-border bg-bg-elevated p-2 text-sm"
          />
          <Button type="button" size="sm" disabled={!message.trim()} onClick={() => void send()}>
            Send
          </Button>
          {note && (
            <p role="status" className="text-xs text-text-muted">
              {note}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
