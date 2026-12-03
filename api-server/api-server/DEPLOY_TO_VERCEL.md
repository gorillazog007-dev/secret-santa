# Deploy Little Secret to Vercel

This folder contains the supplied frontend, the API routes it calls, and the
PostgreSQL schema. Vercel serves `public/index.html` and sends `/api/*` to one
Node.js function. The database is Neon Postgres.

## 1. Push the project to GitHub

In Replit, connect this project to a GitHub repository and push the latest
changes. Vercel imports the code from that repository.

## 2. Create the Vercel project

1. In Vercel, choose **Add New → Project**, then import the GitHub repository.
2. Open **Root Directory** and set it to `artifacts/api-server`.
3. Use the **Other** framework preset. Leave the build command as `pnpm run
   build`; the static site lives in `public`.
4. Keep the default install command so Vercel uses the repository's pnpm
   workspace lockfile.

## 3. Create the Postgres database

1. Create a Neon project in the Neon console.
2. In Neon, choose **Connect** and copy the pooled connection string.
3. In Vercel, open the project’s **Settings → Environment Variables**.
4. Add a variable named `DATABASE_URL` and paste the connection string as its
   value. Enable it for **Production**, **Preview**, and **Development** as
   needed. Do not commit the connection string to Git.

## 4. Create the tables

1. Open the Neon SQL Editor for the database you just created.
2. Copy all of `database/schema.sql` from this folder into the SQL Editor.
3. Run it once. It is safe to run again because the tables and indexes use
   `IF NOT EXISTS`.

## 5. Deploy and verify

1. Return to the Vercel project and deploy the latest commit.
2. Open `/api/healthz`; it should return `{"status":"ok"}`.
3. Open `/api/healthz/db`; it should return `{"status":"ok","database":"ok"}`.
4. Visit the site root, create an account, make a group, and open an invite in a
   second browser to test joining.

## What the backend handles

- Username/password sign-up and sign-in with scrypt password hashes.
- HttpOnly, same-site session cookies stored as one-way token hashes.
- Group creation, invite codes, capacity checks, and membership.
- Three private gift ideas per member, with HTTP/HTTPS-only links.
- Organizer-only draws after every member is ready; no one can draw themself.

The app intentionally uses the username/password form already in the supplied
HTML. Accounts do not have email recovery, so use a unique throwaway password
for this app and do not reuse a password from another service.

## Local notes

The API workflow can run without a database for `/api/healthz`. To use sign-in
or group features locally, set `DATABASE_URL` to a development Neon connection
string and run `database/schema.sql` against that database first.
