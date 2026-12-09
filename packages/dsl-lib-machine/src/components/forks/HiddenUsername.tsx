import React from 'react';

/**
 * @fork
 * @upstream none
 * @lacks a fixed, read-only, invisible username field next to a password field so that the browser pairs the passphrase with ONE saved login; no dsl-ui field is read-only and invisible, FieldSecret has no username twin
 * @considered FieldText, FieldReadOnly
 */

// The browser saves a password under site + username: a fixed username makes the admin passphrase a login of its own, apart from the app-core PIN.
// It is not an input of the user: it is read-only, out of the tab order, hidden from assistive technology and drawn nowhere (sr-only).
export function HiddenUsername() {
  return (
    // violations-suppress: react/no-raw-input a fixed, read-only username for the browser's password manager, not a user input
    <input type="text" name="machine-admin-username" autoComplete="username" value="machine-admin" readOnly tabIndex={-1} aria-hidden="true" className="sr-only" />
  );
}
