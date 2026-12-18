import { describe, it, expect } from 'vitest';
import { buildLegacyTemplateContract, type TemplateContract, type TemplateRendering } from './contract.js';
import { buildLegacyBandedDocumentXml, resolveBandedPalette } from './legacy-banded.js';
import type { CvData } from '../cv/profile.js';

const rendering: TemplateRendering = {
  headerStyle: 'ats-minimal',
  sectionStyle: 'classic-band',
  jobStyle: 'classic-consulting',
};

function contractWith(colors: Record<string, string>, drop: string[] = []): TemplateContract {
  const base = buildLegacyTemplateContract({
    templateContractVersion: 'v1',
    variant: 'ats-core',
    rendering,
  });
  const merged: Record<string, string> = { ...base.styleTokens.colors, ...colors };
  for (const key of drop) delete merged[key];
  return { ...base, styleTokens: { ...base.styleTokens, colors: merged } };
}

const data = {
  name: 'Jane Doe',
  title_line1: 'Lead',
  title_line2: 'Architect',
  years: '12',
  technicalSkills: [{ label: 'Cloud', description: 'AWS' }],
  sectors: ['Energy'],
  domains: ['Safety'],
  experience: [
    {
      company: 'Acme',
      description: 'Industrial group',
      dates: '2020-2024',
      title: 'Architect',
      tasks: ['Design'],
      achievements: [],
      techEnvironment: 'Node',
    },
  ],
  languages: [{ label: 'French', level: 'Native' }],
  education: [{ year: '2010', description: 'MSc' }],
} as unknown as CvData;

describe('legacy-banded palette', () => {
  it('maps contract colour tokens onto the banded roles', () => {
    expect(
      resolveBandedPalette(
        contractWith({
          sectionBannerFill: '#e9eef4',
          sectionBannerText: '#112233',
          accent: '#445566',
          headingText: '#778899',
        }),
      ),
    ).toEqual({ bannerFill: 'E9EEF4', bannerText: '112233', accent: '445566', heading: '778899' });
  });

  it('falls back to the historical colours for missing or invalid tokens', () => {
    expect(resolveBandedPalette(contractWith({ accent: 'not-a-colour' }, ['headingText']))).toMatchObject({
      accent: '7030A0',
      heading: '7030A0',
    });
  });

  it('renders the document with the contract colours only', () => {
    const xml = buildLegacyBandedDocumentXml(
      data,
      contractWith({
        sectionBannerFill: '#E9EEF4',
        sectionBannerText: '#112233',
        accent: '#445566',
        headingText: '#778899',
      }),
      '',
    );
    expect(xml).toContain('w:fill="E9EEF4"');
    expect(xml).toContain('<w:color w:val="112233"/>');
    expect(xml).toContain('<w:color w:val="445566"/>');
    expect(xml).toContain('<w:color w:val="778899"/>');
    expect(xml).not.toContain('7030A0');
    expect(xml).not.toContain('E6E6E6');
  });
});
