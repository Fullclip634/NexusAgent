import { useEffect, useState } from 'react';
import { registerAnnouncer } from '../lib/announcer';

/**
 * Mounted once in App: the only polite live region used for fleeting
 * confirmations such as "Copied". Message-level live regions were removed so a
 * long transcript does not create one live region per message/code block.
 */
export function LiveAnnouncer() {
  const [message, setMessage] = useState('');
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const un = registerAnnouncer((next) => {
      // Clear first so repeating the same text is announced again.
      setMessage('');
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        setMessage(next);
        timer = setTimeout(() => setMessage(''), 2000);
      }, 30);
    });
    return () => {
      un();
      if (timer) clearTimeout(timer);
    };
  }, []);
  return (
    <div role="status" aria-live="polite" className="sr-only">
      {message}
    </div>
  );
}
