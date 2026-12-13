# Node.js File Naming Conventions & Suffixes
!!! NOT APPLIED YET ONLY APPLY ONCE DEVELOPER TELLS YOU !!!
*(Swap `.ts` with `.js`, `.mjs`, or `.cjs` if using plain JavaScript)*

## 1. API & Request Handling
* `.routes.ts` / `.route.ts` — Defines API endpoints and maps them to controllers
* `.controller.ts` / `.handler.ts` — Parses incoming HTTP requests and returns responses
* `.middleware.ts` — Handles auth, logging, rate-limiting, or error catching
* `.validator.ts` / `.schema.ts` — Request payload validation rules (e.g., Zod, Joi, class-validator)

## 2. Business Logic & Data Access
* `.service.ts` — Core business logic decoupled from the HTTP layer
* `.repository.ts` / `.dao.ts` — Direct database queries and ORM calls
* `.model.ts` / `.entity.ts` — Database schema/table definitions (e.g., Mongoose, TypeORM, Prisma)
* `.dto.ts` — Data Transfer Objects defining request/response payload shapes

## 3. Types, Utilities & Configuration
* `.interface.ts` / `.types.ts` — TypeScript interfaces and shared type definitions
* `.enum.ts` — Shared enumerations
* `.util.ts` / `.helper.ts` — Pure, stateless helper functions (e.g., formatting, parsing)
* `.constants.ts` / `.config.ts` — Environment variable mappings and static app settings

## 4. Background Jobs & Events
* `.job.ts` / `.worker.ts` — Cron jobs, queue consumers (BullMQ), or worker threads
* `.subscriber.ts` / `.listener.ts` — Event-driven handlers for pub/sub, webhooks, or WebSockets

## 5. Testing & Mocking
* `.spec.ts` / `.test.ts` — Unit tests
* `.e2e-spec.ts` / `.integration.test.ts` — End-to-end and integration tests
* `.mock.ts` / `.fixture.ts` — Stubbed services and dummy data for testing
