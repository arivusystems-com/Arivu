/**
 * ============================================================================
 * System Invariants Service - Test Hooks
 * ============================================================================
 * 
 * Minimal test hooks for system invariants validation.
 * These tests verify the core invariant logic without requiring full database setup.
 * 
 * For full integration tests, see the main test suite.
 * ============================================================================
 */

const { describe, it, beforeEach, expect, jest, mockModule } = require('../../tests/helpers/jestStyle');
// Mock models for testing
mockModule(require.resolve('../../models/People'), ({
  findOne: jest.fn(),
  find: jest.fn()
}));

mockModule(require.resolve('../../models/Organization'), ({
  findOne: jest.fn(),
  find: jest.fn()
}));

mockModule(require.resolve('../../models/Deal'), ({
  find: jest.fn()
}));

const People = require('../../models/People');
const Organization = require('../../models/Organization');
const Deal = require('../../models/Deal');

// Required after the mocks above so that it picks them up
const {
  validateDelete,
  validateUnlink,
  validateTypeMutation,
  validateRoleInvariant,
  findActiveReferences,
  findActiveReferencesBulk
} = require('../systemInvariants');

/** A Mongoose query: chainable, and resolving to `value` when awaited. */
function query(value) {
  const chain = {
    select: () => chain,
    sort: () => chain,
    limit: () => chain,
    lean: () => Promise.resolve(value),
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject)
  };
  return chain;
}

describe('System Invariants', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    for (const model of [People, Organization]) model.findOne.mockReturnValue(query(null));
    for (const model of [People, Organization, Deal]) model.find.mockReturnValue(query([]));
  });

  describe('validateDelete', () => {
    it('should allow deletion when no active references exist', async () => {
      Deal.find.mockReturnValue(query([]));
      Organization.find.mockReturnValue(query([]));
      People.find.mockReturnValue(query([]));

      const result = await validateDelete({
        moduleKey: 'people',
        recordId: 'person123',
        organizationId: 'org123'
      });

      expect(result.valid).toBe(true);
      expect(result.code).toBe('DELETE_ALLOWED');
    });

    it('should block deletion when active deals reference the person', async () => {
      Deal.find.mockReturnValue(query([
        { _id: 'deal1', name: 'Deal 1', status: 'Open' },
        { _id: 'deal2', name: 'Deal 2', status: 'Open' }
      ]));
      Organization.find.mockReturnValue(query([]));

      const result = await validateDelete({
        moduleKey: 'people',
        recordId: 'person123',
        organizationId: 'org123'
      });

      expect(result.valid).toBe(false);
      expect(result.code).toBe('DELETE_BLOCKED_BY_REFERENCES');
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].moduleKey).toBe('deals');
      expect(result.errors[0].count).toBe(2);
    });

    it('should block deletion when organization is referenced by active deals', async () => {
      Deal.find.mockReturnValue(query([
        { _id: 'deal1', name: 'Deal 1', status: 'Open' }
      ]));
      People.find.mockReturnValue(query([]));

      const result = await validateDelete({
        moduleKey: 'organizations',
        recordId: 'org123',
        organizationId: 'tenant123'
      });

      expect(result.valid).toBe(false);
      expect(result.code).toBe('DELETE_BLOCKED_BY_REFERENCES');
    });
  });

  describe('findActiveReferencesBulk', () => {
    it('should block multiple people in one query batch', async () => {
      Deal.find.mockReturnValue(query([
        { _id: 'deal1', name: 'Deal 1', status: 'Open', contactId: '000000000000000000000001' },
        { _id: 'deal2', name: 'Deal 2', status: 'Open', contactId: '000000000000000000000002' }
      ]));
      Organization.find.mockReturnValue(query([]));

      const blocked = await findActiveReferencesBulk(
        'people',
        ['000000000000000000000001', '000000000000000000000002', '000000000000000000000003'],
        'org123'
      );

      expect(blocked.size).toBe(2);
      expect(blocked.has('000000000000000000000001')).toBe(true);
      expect(blocked.has('000000000000000000000002')).toBe(true);
      expect(blocked.has('000000000000000000000003')).toBe(false);
    });

    it('should block organizations referenced by people and deals in bulk', async () => {
      Deal.find.mockReturnValue(query([
        { _id: 'deal1', name: 'Deal 1', status: 'Open', accountId: '000000000000000000000004' }
      ]));
      People.find.mockReturnValue(query([
        { _id: '000000000000000000000001', first_name: 'A', last_name: 'B', organization: '000000000000000000000005' }
      ]));
      Organization.find.mockReturnValue(query([]));

      const blocked = await findActiveReferencesBulk(
        'organizations',
        ['000000000000000000000004', '000000000000000000000005', '000000000000000000000006'],
        'tenant123'
      );

      expect(blocked.size).toBe(2);
      expect(blocked.has('000000000000000000000004')).toBe(true);
      expect(blocked.has('000000000000000000000005')).toBe(true);
    });
  });

  describe('validateUnlink', () => {
    it('should allow unlink when no active deals reference both', async () => {
      People.findOne.mockReturnValue(query({
        _id: 'person123',
        organization: 'org123'
      }));
      Deal.find.mockReturnValue(query([]));

      const result = await validateUnlink({
        moduleKey: 'people',
        recordId: 'person123',
        organizationId: 'org123',
        updateData: { organization: null }
      });

      expect(result.valid).toBe(true);
      expect(result.code).toBe('UNLINK_ALLOWED');
    });

    it('should block unlink when active deals reference both person and organization', async () => {
      People.findOne.mockReturnValue(query({
        _id: 'person123',
        organization: 'org123'
      }));
      Deal.find.mockReturnValue(query([
        { _id: 'deal1', name: 'Deal 1', status: 'Open' },
        { _id: 'deal2', name: 'Deal 2', status: 'Open' }
      ]));

      const result = await validateUnlink({
        moduleKey: 'people',
        recordId: 'person123',
        organizationId: 'org123',
        updateData: { organization: null }
      });

      expect(result.valid).toBe(false);
      expect(result.code).toBe('UNLINK_BLOCKED_BY_ACTIVE_DEALS');
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].count).toBe(2);
    });
  });

  describe('validateTypeMutation', () => {
    it('should allow adding new types', async () => {
      Organization.findOne.mockReturnValue(query({
        _id: 'org123',
        types: ['Customer']
      }));

      const result = await validateTypeMutation({
        moduleKey: 'organizations',
        recordId: 'org123',
        organizationId: 'tenant123',
        updateData: { types: ['Customer', 'Partner'] }
      });

      expect(result.valid).toBe(true);
      expect(result.code).toBe('TYPE_MUTATION_ALLOWED');
    });

    it('should block removal of existing types', async () => {
      Organization.findOne.mockReturnValue(query({
        _id: 'org123',
        types: ['Customer', 'Partner']
      }));

      const result = await validateTypeMutation({
        moduleKey: 'organizations',
        recordId: 'org123',
        organizationId: 'tenant123',
        updateData: { types: ['Customer'] }
      });

      expect(result.valid).toBe(false);
      expect(result.code).toBe('TYPE_REMOVAL_NOT_ALLOWED');
      expect(result.errors[0].removedTypes).toContain('Partner');
    });
  });

  describe('validateRoleInvariant', () => {
    it('should allow setting primaryContact for Partner organization', async () => {
      Organization.findOne.mockReturnValue(query({
        _id: 'org123',
        types: ['Partner'],
        primaryContact: null
      }));
      People.findOne.mockReturnValue(query({
        _id: 'person123',
        email: 'test@example.com'
      }));

      const result = await validateRoleInvariant({
        moduleKey: 'organizations',
        recordId: 'org123',
        organizationId: 'tenant123',
        updateData: { types: ['Partner'], primaryContact: 'person123' }
      });

      expect(result.valid).toBe(true);
    });

    it('should block duplicate Partner Contact creation', async () => {
      Organization.findOne.mockReturnValue(query({
        _id: 'org123',
        types: ['Partner'],
        primaryContact: 'person1'
      }));
      People.findOne
        .mockReturnValueOnce(query({ _id: 'person1', email: 'test@example.com' }))
        .mockReturnValueOnce(query({ _id: 'person2', email: 'test@example.com' }));

      const result = await validateRoleInvariant({
        moduleKey: 'organizations',
        recordId: 'org123',
        organizationId: 'tenant123',
        updateData: { types: ['Partner'], primaryContact: 'person2' }
      });

      expect(result.valid).toBe(false);
      expect(result.code).toBe('PARTNER_CONTACT_DUPLICATE');
    });
  });
});
