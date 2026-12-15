# Roadmap in Settings

**Why.** The team should see what is coming to Pageflow, and how far along it is, without asking. Approved on 2026-12-15.

**What**
- A “Roadmap” tab in Settings with a List view and a Board view. The view is part of the address.
- Phases hold items; items hold a description, steps, a status and a planned date (“To be confirmed” until set).
- Statuses: Not started, Design preview, In progress, In review, Complete. The owner sets them.
- Progress is always the share of finished steps. It is never stored.
- The owner can add, edit, reorder and delete phases, items and steps, and tick steps. Deleting phases and items asks first.
- Members see the same views without edit controls. The server refuses their writes.
- It starts with the three phases of the roadmap PDF. Its steps were drafted from the PDF's text. Each Phase 3 tool is its own item.
- Pageflow's own look in light and dark. On phones the board scrolls sideways inside itself.

**Not included:** comments, notifications, assignees, drag and drop, AI tools for the roadmap.

**Approaches**
- *Tables in the database (chosen):* editable in the app, each change is small, ticking a step can't overwrite another edit.
- *One JSON document in `settings`:* less code, but every tick rewrites everything.
- *Hard-coded:* quickest, but the owner couldn't edit it.
