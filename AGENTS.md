# Canvas

Single-account terminal canvas for existing herdr windows. Read [CONTRIBUTING.md](CONTRIBUTING.md)
first: it describes the architecture, the layout and the conventions of this repository.

- Never attach tests to real user sessions. Use isolated sockets and synthetic data.
- Keep credentials and runtime databases outside the checkout.
- Keep private operational notes and environment-specific tests out of this repository.
- Never hand-compress code onto long lines; `npm run format` decides the format.
- Have an independent agent review each change for best practices, simplicity and related
  inconsistencies before delivery.
