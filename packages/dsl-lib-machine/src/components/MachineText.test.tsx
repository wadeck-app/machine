import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MachineText } from './MachineText.js';

const monoNames = (root: HTMLElement): Array<string | null> => Array.from(root.querySelectorAll('span.font-mono')).map((s) => s.textContent);

describe('MachineText', () => {
  it('puts every occurrence of the given names of a sentence in the machine font, the rest stays plain', () => {
    render(<p data-testid="p"><MachineText text="Stored on thinkcentre; laptop was told about thinkcentre" names={['thinkcentre', 'laptop']} /></p>);
    const p = screen.getByTestId('p');
    expect(p).toHaveTextContent('Stored on thinkcentre; laptop was told about thinkcentre');
    expect(monoNames(p)).toEqual(['thinkcentre', 'laptop', 'thinkcentre']);
  });

  it('a name with regex characters is matched literally, an empty list changes nothing', () => {
    render(<p data-testid="p"><MachineText text="a.b and axb" names={['a.b']} /></p>);
    expect(monoNames(screen.getByTestId('p'))).toEqual(['a.b']);
    render(<p data-testid="q"><MachineText text="plain" names={[]} /></p>);
    expect(screen.getByTestId('q').querySelector('span.font-mono')).toBeNull();
    expect(screen.getByTestId('q')).toHaveTextContent('plain');
  });

  it('is ONE run of the dsl-ui Text (the names are its child Texts), no paragraph of its own', () => {
    render(<p data-testid="p"><MachineText text="Run laptop first" names={['laptop']} /></p>);
    const p = screen.getByTestId('p');
    expect(p.children).toHaveLength(1);
    expect(p.children[0]?.tagName).toBe('SPAN');
    expect(p.children[0]?.children).toHaveLength(2);
  });

  it('a sentence that starts with a name starts with a child (empty leading words)', () => {
    render(<p data-testid="p"><MachineText text="laptop is online" names={['laptop']} /></p>);
    const p = screen.getByTestId('p');
    expect(p).toHaveTextContent('laptop is online');
    expect(monoNames(p)).toEqual(['laptop']);
  });

  it('the tone and the size of the sentence go to every plain piece (a child inherits nothing), a machine name keeps the default tone', () => {
    render(<p data-testid="p"><MachineText text="Told laptop now" names={['laptop']} tone="muted" size="xs" /></p>);
    const p = screen.getByTestId('p');
    const run = p.children[0] as HTMLElement;
    expect(run.className).toMatch(/text-muted/);
    expect(run.className).toMatch(/text-xs/);
    const [name, after] = Array.from(run.children) as HTMLElement[];
    expect(name?.className).toMatch(/font-mono/);
    expect(name?.className).toMatch(/text-xs/);
    expect(name?.className).not.toMatch(/text-muted/);
    expect(after?.className).toMatch(/text-muted/);
    expect(after?.className).toMatch(/text-xs/);
  });
});
