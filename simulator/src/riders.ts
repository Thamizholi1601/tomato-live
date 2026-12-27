export interface SimRider {
  id: string;
  token: string;
  capacity: number;
  lat: number;
  lng: number;
  activeOrders: number;
}

export function createRiderMover(riders: SimRider[], baseUrl: string) {
  let locationUpdates = 0;
  let locationErrors = 0;

  async function pingAllRiders() {
    const batchSize = 25;
    for (let i = 0; i < riders.length; i += batchSize) {
      const batch = riders.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (r) => {
          // Small realistic drift per 5s tick (~15–30m)
          r.lat += (Math.random() - 0.5) * 0.0005;
          r.lng += (Math.random() - 0.5) * 0.0005;
          try {
            const res = await fetch(`${baseUrl}/api/riders/${r.id}/location`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${r.token}`,
              },
              body: JSON.stringify({ latitude: r.lat, longitude: r.lng }),
            });
            if (res.ok) locationUpdates += 1;
            else locationErrors += 1;
          } catch {
            locationErrors += 1;
          }
        })
      );
    }
  }

  return {
    pingAllRiders,
    getStats: () => ({ locationUpdates, locationErrors }),
  };
}
