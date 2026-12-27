import { PrismaClient, RiderAvailability, UserRole } from '@prisma/client';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import Redis from 'ioredis';

dotenv.config();

const prisma = new PrismaClient();

const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD || 'TomatoLive123!';
const REDIS_GEO_KEY = 'riders:geo';

async function main() {
  console.log('Seeding Tomato Live database...');

  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);

  // Admin
  const admin = await prisma.user.upsert({
    where: { email: 'admin@tomatolive.dev' },
    update: { name: 'Tomato Admin', passwordHash, role: UserRole.ADMIN },
    create: {
      name: 'Tomato Admin',
      email: 'admin@tomatolive.dev',
      passwordHash,
      role: UserRole.ADMIN,
    },
  });

  // Customers
  const customer1 = await prisma.user.upsert({
    where: { email: 'customer1@tomatolive.dev' },
    update: { name: 'Aarav Sharma', passwordHash, role: UserRole.CUSTOMER },
    create: {
      name: 'Aarav Sharma',
      email: 'customer1@tomatolive.dev',
      passwordHash,
      role: UserRole.CUSTOMER,
    },
  });

  const customer2 = await prisma.user.upsert({
    where: { email: 'customer2@tomatolive.dev' },
    update: { name: 'Priya Nair', passwordHash, role: UserRole.CUSTOMER },
    create: {
      name: 'Priya Nair',
      email: 'customer2@tomatolive.dev',
      passwordHash,
      role: UserRole.CUSTOMER,
    },
  });

  // Restaurants (Chennai coordinates matching evaluation example near 13.0827, 80.2707)
  const restaurantSeeds = [
    {
      email: 'spice@tomatolive.dev',
      ownerName: 'Spice Garden Owner',
      name: 'Spice Garden Kitchen',
      latitude: 13.0827,
      longitude: 80.2707,
      menu: [
        { name: 'Masala Dosa', description: 'Crispy crepe with spiced potato filling', price: 120 },
        { name: 'Paneer Butter Masala', description: 'Cottage cheese in creamy tomato gravy', price: 240 },
        { name: 'Hyderabadi Veg Biryani', description: 'Aromatic basmati rice with vegetables', price: 220 },
        { name: 'Filter Coffee', description: 'Traditional South Indian coffee', price: 60 },
      ],
    },
    {
      email: 'coastal@tomatolive.dev',
      ownerName: 'Coastal Bites Owner',
      name: 'Coastal Bites Bistro',
      latitude: 13.0895,
      longitude: 80.2785,
      menu: [
        { name: 'Grilled Pepper Chicken', description: 'Herb-marinated chicken with pepper jus', price: 290 },
        { name: 'Malabar Parotta Set', description: 'Flaky layered flatbread (2 pcs)', price: 110 },
        { name: 'Mango Lassi', description: 'Chilled yogurt mango drink', price: 90 },
        { name: 'Cheese Margherita Pizza', description: 'Wood-fired thin crust pizza', price: 260 },
      ],
    },
  ];

  const createdRestaurants = [];
  for (const r of restaurantSeeds) {
    const owner = await prisma.user.upsert({
      where: { email: r.email },
      update: { name: r.ownerName, passwordHash, role: UserRole.RESTAURANT },
      create: {
        name: r.ownerName,
        email: r.email,
        passwordHash,
        role: UserRole.RESTAURANT,
      },
    });

    const restaurant = await prisma.restaurant.upsert({
      where: { userId: owner.id },
      update: { name: r.name, latitude: r.latitude, longitude: r.longitude, isActive: true },
      create: {
        userId: owner.id,
        name: r.name,
        latitude: r.latitude,
        longitude: r.longitude,
        isActive: true,
      },
    });

    for (const item of r.menu) {
      await prisma.menuItem.upsert({
        where: { restaurantId_name: { restaurantId: restaurant.id, name: item.name } },
        update: { description: item.description, price: item.price, isAvailable: true },
        create: {
          restaurantId: restaurant.id,
          name: item.name,
          description: item.description,
          price: item.price,
          isAvailable: true,
        },
      });
    }

    createdRestaurants.push(restaurant);
  }

  // Riders near central Chennai
  const riderSeeds = [
    { email: 'rider1@tomatolive.dev', name: 'Karthik Rider', lat: 13.0842, lng: 80.2721, capacity: 2 },
    { email: 'rider2@tomatolive.dev', name: 'Vikram Rider', lat: 13.0860, lng: 80.2740, capacity: 2 },
    { email: 'rider3@tomatolive.dev', name: 'Divya Rider', lat: 13.0910, lng: 80.2792, capacity: 3 },
  ];

  const now = new Date();
  const createdRiders = [];
  for (const rd of riderSeeds) {
    const user = await prisma.user.upsert({
      where: { email: rd.email },
      update: { name: rd.name, passwordHash, role: UserRole.RIDER },
      create: {
        name: rd.name,
        email: rd.email,
        passwordHash,
        role: UserRole.RIDER,
      },
    });

    const rider = await prisma.rider.upsert({
      where: { userId: user.id },
      update: {
        latitude: rd.lat,
        longitude: rd.lng,
        capacity: rd.capacity,
        availabilityStatus: RiderAvailability.ONLINE,
        lastLocationAt: now,
      },
      create: {
        userId: user.id,
        latitude: rd.lat,
        longitude: rd.lng,
        capacity: rd.capacity,
        activeOrderCount: 0,
        availabilityStatus: RiderAvailability.ONLINE,
        lastLocationAt: now,
      },
    });

    createdRiders.push(rider);
  }

  // Populate Redis GEO index if Redis is reachable
  if (process.env.REDIS_URL) {
    const redis = new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest: 2,
      lazyConnect: true,
    });
    try {
      await redis.connect();
      for (const rider of createdRiders) {
        await redis.geoadd(REDIS_GEO_KEY, rider.longitude, rider.latitude, rider.id);
      }
      console.log(`Synced ${createdRiders.length} seeded riders to Redis GEO.`);
    } catch (err) {
      console.warn('Warning: could not sync seeded riders to Redis GEO:', (err as Error).message);
    } finally {
      redis.disconnect();
    }
  }

  console.log('Seed completed successfully:');
  console.log(`  Admin:       ${admin.email} / ${DEMO_PASSWORD}`);
  console.log(`  Customers:   ${customer1.email}, ${customer2.email} / ${DEMO_PASSWORD}`);
  console.log(`  Restaurants: ${createdRestaurants.map((r) => `${r.name} (${r.id})`).join(', ')}`);
  console.log(`  Riders:      ${createdRiders.map((r) => `${r.id}`).join(', ')}`);
}

main()
  .catch((e) => {
    console.error('Seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
