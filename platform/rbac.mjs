export const ROLES = ['owner', 'admin', 'producer', 'director', 'editor', 'reviewer', 'viewer'];

export const PERMISSIONS = [
  'organization.manage',
  'workspace.manage',
  'production.create',
  'production.view',
  'production.manage',
  'graph.write',
  'asset.write',
  'job.create',
  'job.manage',
  'approval.review',
];

const matrix = {
  owner: ['*'],
  admin: ['organization.manage', 'workspace.manage', 'production.create', 'production.view', 'production.manage', 'graph.write', 'asset.write', 'job.create', 'job.manage', 'approval.review'],
  producer: ['workspace.manage', 'production.create', 'production.view', 'production.manage', 'graph.write', 'asset.write', 'job.create', 'job.manage', 'approval.review'],
  director: ['production.view', 'production.manage', 'graph.write', 'asset.write', 'job.create', 'job.manage', 'approval.review'],
  editor: ['production.view', 'graph.write', 'asset.write', 'job.create'],
  reviewer: ['production.view', 'approval.review'],
  viewer: ['production.view'],
};

export const hasPermission = (role, permission) =>
  Boolean(matrix[role]?.includes('*') || matrix[role]?.includes(permission));

export const assertRole = (role) => {
  if (!ROLES.includes(role)) {
    const error = new Error(`Unknown role: ${role}`);
    error.statusCode = 422;
    throw error;
  }
  return role;
};

export const assertPermission = (membership, permission) => {
  if (!membership) {
    const error = new Error('Organization membership is required');
    error.statusCode = 403;
    throw error;
  }
  if (!hasPermission(membership.role, permission)) {
    const error = new Error(`${membership.role} cannot ${permission}`);
    error.statusCode = 403;
    throw error;
  }
};
