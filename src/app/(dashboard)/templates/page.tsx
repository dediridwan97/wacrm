'use client';

// Dedicated Template page (LabbaikWA): the same manager that lives in
// Settings, promoted to its own sidebar entry so templates are not
// buried under configuration. One implementation, two entry points.

import { TemplateManager } from '@/components/settings/template-manager';

export default function TemplatesPage() {
  return (
    <div className="mx-auto w-full max-w-6xl p-4 sm:p-6">
      <TemplateManager />
    </div>
  );
}
