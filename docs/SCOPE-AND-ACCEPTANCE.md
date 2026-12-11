# Collaborative project management: delivery scope

The portfolio card and original repository set the scope: an authenticated Kanban board, live collaboration across Socket.IO servers using Redis Pub/Sub, offline use with a service worker and IndexedDB, and Docker. Existing descriptive files remain unchanged. Uses React, TypeScript and Node.js. MongoDB is named on the portfolio card and takes precedence over the legacy architecture document's generic relational database description.

## Deployment decision

Deliver a working public deployment using a verified existing no-cost host that supports WebSockets. Use a scoped MongoDB Atlas database and Redis only after verifying capacity and access: no paid services, new accounts or reuse of another project's credentials without scope. Keep a separate AWS infrastructure configuration for EC2 Auto Scaling, load balancing and CloudFront, including documented validation and deployment. Do not apply it or create AWS resources. Public deployment documentation will say what actually ran where. Prove the multi-instance integration in an isolated environment rather than claiming the public free tier offers redundant instances.

## Architecture and risk controls

- MongoDB is the source of truth: a board snapshot carries a monotonic version; write with an atomic compare-and-swap on the prior version. Require a client-generated operation ID to deduplicate retries, namespace by board, and use per-card revisions to detect conflicting edits. User membership comes from the database and authenticated session, never a client-supplied role.
- Redis carries current change notifications between Socket.IO instances. On reconnect, revalidate membership and fetch an authoritative snapshot because Redis Pub/Sub does not replay missed notifications. Use authenticated Socket.IO rooms and explicit payloads. Do not broadcast session cookies or credentials.
- IndexedDB queues only the signed-in user's changes; replay after reconnect and surface conflicts without overwriting newer changes. The service worker caches the static shell only, never API responses. Clear or isolate offline records at session changes. Do not show a write as saved when merely queued.
- Application UI and accessible controls in English and RTL Arabic, at desktop and mobile widths: sessions, board overview, interactive Kanban, card details/editing, connection/offline state, conflict recovery. Provide keyboard controls in addition to drag-and-drop.

## Release checks

1. Test board operations, revision checks, deduplication and membership denial. Use two authenticated clients on separate server instances behind Redis and compare state after reconnect.
2. Simulate an offline edit with cache and IndexedDB, restart the client, reconnect and replay. Verify stable ordering for successful operations, and recover visibly from a concurrent change.
3. Verify unauthorized board/socket subscription denial, no prior-user data after sign-out, input limits and abuse controls; test production configuration does not use local fallback storage.
4. Build Docker via CI and reproduce launch in an isolated environment. Validate AWS IaC and documentation without applying it. Verify the public host and persistent data across a restart if the approved hosting route supports it.
5. Inspect all rendered pages and states in both languages on mobile and desktop. Then verify the project's portfolio and LinkedIn launch checklist. A running build or static shell alone is not a launch.
