import React from 'react';
import { reportAuthoringMistake } from '@wadeck-app/dsl-ui';

/**
 * @fork
 * @upstream FieldHiddenUsername
 * @lacks a fixed, read-only, invisible username field next to a password field so that the browser pairs the password with ONE saved login; FieldSecret (dsl-ui 507) has no username prop that draws its own hidden twin (its doc tells the consumer to add one), and FieldText cannot be read-only and invisible
 * @considered FieldText, FieldReadOnly
 */

export interface HiddenUsernameProps {
  /** The fixed login the browser's password manager pairs with the password field next to it. Required: without it nothing is drawn. */
  username: string;
  /** The name of the input (default `username`). Two logins on one site use two names. */
  name?: string;
}

/**
 * The browser saves a password under site + username: a fixed username makes a password a login of its own. It is not an input of the user:
 * it is read-only, out of the tab order, hidden from assistive technology and drawn nowhere (sr-only).
 *
 * @dsl-view-candidate status: incubating (used by one project only; no story or docs page yet; not proposed)
 */
export function HiddenUsername({ username, name = 'username' }: HiddenUsernameProps) {
  if (typeof username !== 'string' || username === '') {
    reportAuthoringMistake('[HiddenUsername] username is required: pass the fixed login the password manager pairs with the password field. Nothing is drawn.');
    return null;
  }
  return (
    // violations-suppress: react/no-raw-input a fixed, read-only username for the browser's password manager, not a user input
    <input type="text" name={name} autoComplete="username" value={username} readOnly tabIndex={-1} aria-hidden="true" className="sr-only" />
  );
}
