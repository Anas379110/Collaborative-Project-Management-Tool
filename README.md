# Real-Time Collaborative Project Management Tool
**Real-Time Collaborative Project Management Tool** · Category: Full Stack

> The source code is not published in this repository.

## Project Overview
Kanban board with WebSocket-based collaboration and offline support.

## Highlights
- Socket.io + Redis Pub/Sub for distributed WebSockets
- Offline-first via Service Workers + IndexedDB
- AWS EC2 Auto-Scaling + CloudFront CDN

## Role
Full Stack Developer: frontend, backend services, databases, and deployment.

## Technologies Used
React, TypeScript, Node.js, Socket.io, MongoDB, Redis Pub/Sub, Docker, AWS

Details in [TECHSTACK.md](./TECHSTACK.md).

## Current implementation

The working application is built from this repository. The note at the top describes the earlier documentation-only state; retained here as project history. The Kanban workspace uses React and TypeScript, Node.js, Socket.IO with the Redis adapter, and MongoDB for durable state. MongoDB matches the portfolio's technology list. It does not use the relational store described in the earlier generic architecture note. Redis notifications are not durable; reconnecting clients fetch the current board from MongoDB. A service worker caches only the shell and generated assets. IndexedDB stores the current browser's offline workspace and unsent edits. Recent operation IDs are tracked per board and actor; after the 200-receipt window, revision checks remain the guard against replaying stale edits.
For a single hosted instance, explicitly set `REALTIME_TRANSPORT=single-instance`: Socket.IO uses its in-process adapter and MongoDB still stores authoritative state and request limits. This mode is not suitable for horizontally scaled services. Docker Compose and the AWS deployment configuration leave the transport in Redis mode and test fan-out across separate processes.

Start a local isolated stack with `docker compose up --build` and open `http://localhost:8080`. Tests run with `npm test`, type checking with `npm run typecheck`, and the production client build with `npm run build`. The two-process integration harness is exercised in CI with isolated MongoDB and Redis services. For server configuration see the deployment section in [scope and acceptance](docs/SCOPE-AND-ACCEPTANCE.md). Do not place credentials in the repository.

[AWS infrastructure configuration](infra/aws/) describes EC2 Auto Scaling, an HTTPS load balancer and CloudFront. It is validated as code, not deployed to AWS.

## Hosted deployment

- [Open Fieldboard](https://fieldboard-app.onrender.com/) · [Service health](https://fieldboard-app.onrender.com/health)
- Render hosts the application as one Docker web service. It can sleep when idle, so the first request may take longer. The hosted service uses in-process Socket.IO; the Redis-backed multi-instance path belongs to Docker Compose and the checked-in AWS infrastructure, not the current Render deployment.
- MongoDB Atlas M0 stores the hosted data. It matches the project's MongoDB stack and fits this service without a paid database. Atlas is a managed dependency; the application itself was not deployed with the AWS infrastructure in this repository.
- [Verified Docker build](https://github.com/Anas379110/Collaborative-Project-Management-Tool/actions/runs/48761095571) · [Social preview](https://fieldboard-app.onrender.com/og.png)
