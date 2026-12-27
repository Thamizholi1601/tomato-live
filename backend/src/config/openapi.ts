export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live API',
    version: '1.0.0',
    description:
      'Production-grade Order Dispatch and Live Tracking Backend built with Node.js, TypeScript, Express, PostgreSQL (Prisma), Redis GEO, BullMQ, SSE, and tool-calling AI customer support.',
  },
  servers: [
    { url: '/', description: 'Current server' },
    { url: 'http://localhost:4000', description: 'Local development server' },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: false },
          error: {
            type: 'object',
            properties: {
              code: { type: 'string', example: 'VALIDATION_ERROR' },
              message: { type: 'string', example: 'Human-readable explanation' },
            },
          },
        },
      },
      Order: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          customerId: { type: 'string', format: 'uuid' },
          restaurantId: { type: 'string', format: 'uuid' },
          assignedRiderId: { type: 'string', format: 'uuid', nullable: true },
          status: {
            type: 'string',
            enum: ['PENDING_PAYMENT', 'PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
          },
          total: { type: 'number', example: 240 },
          paymentStatus: { type: 'string', enum: ['PENDING', 'SUCCEEDED', 'FAILED'] },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
  paths: {
    '/health': {
      get: {
        tags: ['System'],
        summary: 'Health check for API, PostgreSQL, and Redis',
        responses: {
          '200': { description: 'All dependencies healthy' },
          '503': { description: 'One or more dependencies unhealthy' },
        },
      },
    },
    '/api/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register a new user (CUSTOMER, RESTAURANT, RIDER, ADMIN)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'email', 'password'],
                properties: {
                  name: { type: 'string', example: 'Aarav Sharma' },
                  email: { type: 'string', format: 'email', example: 'aarav@example.com' },
                  password: { type: 'string', minLength: 8, example: 'StrongPass123!' },
                  role: { type: 'string', enum: ['CUSTOMER', 'RESTAURANT', 'RIDER', 'ADMIN'] },
                  restaurantName: { type: 'string' },
                  latitude: { type: 'number' },
                  longitude: { type: 'number' },
                  capacity: { type: 'integer', minimum: 1, maximum: 10 },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'User registered with JWT token' },
          '409': { description: 'Email already exists', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
    },
    '/api/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Login and obtain JWT token',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Authenticated successfully' },
          '401': { description: 'Invalid credentials' },
        },
      },
    },
    '/api/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Get authenticated user profile',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'Current user profile' },
          '401': { description: 'Unauthorized' },
        },
      },
    },
    '/api/restaurants': {
      get: {
        tags: ['Restaurants'],
        summary: 'List active restaurants and their menu items',
        responses: { '200': { description: 'List of restaurants' } },
      },
    },
    '/api/orders': {
      post: {
        tags: ['Orders'],
        summary: 'Create a new order (starts in PENDING_PAYMENT; requires Idempotency-Key)',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: true,
            schema: { type: 'string' },
            description: 'Unique client key ensuring duplicate requests do not create duplicate orders',
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['restaurantId', 'items'],
                properties: {
                  restaurantId: { type: 'string', format: 'uuid' },
                  items: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['quantity'],
                      properties: {
                        menuItemId: { type: 'string', format: 'uuid' },
                        itemName: { type: 'string', example: 'Masala Dosa' },
                        quantity: { type: 'integer', minimum: 1, example: 2 },
                        unitPrice: { type: 'number', example: 120 },
                      },
                    },
                  },
                  deliveryLatitude: { type: 'number', example: 13.09 },
                  deliveryLongitude: { type: 'number', example: 80.28 },
                  deliveryAddress: { type: 'string', example: 'Anna Nagar, Chennai' },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Order created (or replayed idempotently)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } } },
          '400': { description: 'Missing Idempotency-Key or validation error' },
          '409': { description: 'Idempotency-Key reused with different payload' },
        },
      },
      get: {
        tags: ['Orders'],
        summary: 'List orders scoped to the authenticated user role',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'List of orders' } },
      },
    },
    '/api/orders/{id}': {
      get: {
        tags: ['Orders'],
        summary: 'Get order details (ownership/role enforced)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': { description: 'Order details', content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } } },
          '403': { description: 'Forbidden' },
          '404': { description: 'Not found' },
        },
      },
    },
    '/api/orders/{id}/status': {
      post: {
        tags: ['Orders'],
        summary: 'Transition order status through legal state machine (READY enqueues async dispatch)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['status'],
                properties: {
                  status: { type: 'string', enum: ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] },
                  reason: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Order status updated' },
          '403': { description: 'Insufficient role or ownership' },
          '409': { description: 'Illegal transition or payment required' },
        },
      },
    },
    '/api/orders/{id}/track': {
      get: {
        tags: ['Tracking'],
        summary: 'Subscribe to live SSE order tracking stream (location, status, ETA, heartbeat)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'token', in: 'query', required: false, schema: { type: 'string' }, description: 'Optional JWT fallback for browser EventSource' },
        ],
        responses: {
          '200': { description: 'text/event-stream SSE stream' },
          '403': { description: 'Forbidden' },
        },
      },
    },
    '/api/riders/{id}/location': {
      post: {
        tags: ['Riders'],
        summary: 'Update authenticated rider location (Redis GEO + PostgreSQL + SSE broadcast)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  latitude: { type: 'number', example: 13.0827 },
                  longitude: { type: 'number', example: 80.2707 },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Rider location updated' },
          '403': { description: 'Forbidden (not own rider)' },
        },
      },
    },
    '/api/riders/{id}/offers': {
      get: {
        tags: ['Riders', 'Evaluation'],
        summary: 'List valid non-expired dispatch offers for a rider',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': {
            description: 'Active offers',
            content: {
              'application/json': {
                example: { offers: [{ offer_id: 'offer-uuid', order_id: 'order-uuid' }] },
              },
            },
          },
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        tags: ['Riders', 'Dispatch'],
        summary: 'Accept a dispatch offer (transaction-safe, row-locked, capacity-checked)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'offerId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': { description: 'Offer accepted and order assigned' },
          '409': { description: 'Offer expired, already assigned, rider offline, or rider at capacity' },
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/reject': {
      post: {
        tags: ['Riders', 'Dispatch'],
        summary: 'Reject a pending offer and trigger immediate re-dispatch',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'offerId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': { description: 'Offer rejected' },
          '409': { description: 'Offer not pending' },
        },
      },
    },
    '/api/riders/{id}/orders': {
      get: {
        tags: ['Riders'],
        summary: 'List assigned orders for a rider',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { '200': { description: 'Assigned orders' } },
      },
    },
    '/api/payments/webhook': {
      post: {
        tags: ['Payments', 'Evaluation'],
        summary: 'Receive HMAC-SHA256 signed payment webhook (raw body verification + replay protection)',
        parameters: [
          {
            name: 'X-Signature',
            in: 'header',
            required: true,
            schema: { type: 'string', example: 't=1735300000,v1=<hex-hmac-sha256>' },
            description: 'HMAC-SHA256(secret, "<t>.<raw body>")',
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              example: {
                id: 'evt_123',
                type: 'payment.succeeded',
                data: { order_id: 'order-uuid', amount: 100 },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Webhook processed (or ignored idempotently as duplicate)' },
          '400': { description: 'Amount mismatch or invalid payload' },
          '401': { description: 'Invalid signature or expired timestamp' },
        },
      },
    },
    '/api/payments/mock-initiate': {
      post: {
        tags: ['Payments'],
        summary: 'Demo helper that generates & verifies a mock payment webhook server-side',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['orderId'],
                properties: {
                  orderId: { type: 'string', format: 'uuid' },
                  outcome: { type: 'string', enum: ['succeeded', 'failed'], default: 'succeeded' },
                },
              },
            },
          },
        },
        responses: { '200': { description: 'Mock payment processed' } },
      },
    },
    '/api/support/ask': {
      post: {
        tags: ['AI Support'],
        summary: 'Ask AI customer support about your own order using real data tools',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['orderId', 'question'],
                properties: {
                  orderId: { type: 'string', format: 'uuid' },
                  question: { type: 'string', example: 'Where is my order and why is it late?' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Grounded answer with tools_used and underlying data' },
          '403': { description: 'Forbidden (not owner)' },
        },
      },
    },
    '/api/eval/actors': {
      post: {
        tags: ['Evaluation'],
        summary: 'Create evaluation actors and JWTs (enabled ONLY when EVAL_MODE=true)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              example: {
                riders: 10,
                restaurants: 2,
                customers: 5,
                near: { lat: 13.0827, lng: 80.2707 },
                rider_capacity: 2,
              },
            },
          },
        },
        responses: {
          '201': { description: 'Created actors with working JWT tokens' },
          '404': { description: 'Disabled when EVAL_MODE is not true' },
        },
      },
    },
    '/api/admin/metrics': {
      get: {
        tags: ['Admin'],
        summary: 'Aggregate order, rider, offer, and dispatch metrics (ADMIN only)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Metrics snapshot' } },
      },
    },
    '/api/admin/riders': {
      get: {
        tags: ['Admin'],
        summary: 'List riders (ADMIN only)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Riders list' } },
      },
    },
    '/api/admin/orders': {
      get: {
        tags: ['Admin'],
        summary: 'List orders (ADMIN only)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Orders list' } },
      },
    },
    '/api/admin/dispatch': {
      get: {
        tags: ['Admin'],
        summary: 'List recent dispatch offers (ADMIN only)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Dispatch offers list' } },
      },
    },
  },
};
