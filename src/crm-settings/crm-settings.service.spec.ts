import {
  defaultContractPrefix,
  formatContractNumber,
  parseContractSequence,
} from './crm-settings.service';

describe('contract numbering', () => {
  it('builds the default prefix from the project name', () => {
    expect(defaultContractPrefix('Avenue Plaza')).toBe('AVE');
    expect(defaultContractPrefix('Ўзбекистон 2')).toBe('ЎЗБ');
    expect(defaultContractPrefix('123')).toBe('CON');
  });

  it('formats numbers with optional padding', () => {
    expect(formatContractNumber('AVE', 9, 0)).toBe('AVE-9');
    expect(formatContractNumber('AVE', 9, 3)).toBe('AVE-009');
    expect(formatContractNumber('', 12, 0)).toBe('12');
  });

  it('parses only numbers in the project format', () => {
    expect(parseContractSequence('AVE-12', 'AVE')).toBe(12);
    expect(parseContractSequence('ave-007', 'AVE')).toBe(7);
    expect(parseContractSequence('12/2026', 'AVE')).toBeNull();
    expect(parseContractSequence('A.B-3', 'A.B')).toBe(3);
    expect(parseContractSequence('45', '')).toBe(45);
  });
});
