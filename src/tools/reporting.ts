import { z } from 'zod';
import { ToastClient } from '../clients/toast.js';
import type { Order, MenuItemSales } from '../types/index.js';

/**
 * Reporting & Analytics Tools
 */

/**
 * Net sales the way Toast's own Sales Summary reports it: the sum of every
 * non-voided selection's `price`. Toast prorates check-level discounts onto
 * selections, and `price` already includes modifiers, so nothing is added or
 * subtracted twice. `check.amount` is not used for sales: it includes service
 * charges (auto-gratuity, fees), which are not sales, and it is already net of
 * check discounts, so subtracting those again undercounted.
 * Service charges are reported on their own lines, never inside net sales: serviceFeeAmount is
 * the house's share (non-gratuity charges such as a service fee), gratuityServiceChargeAmount
 * is auto-gratuity paid out to staff.
 */
export function summarizeSales(orders: Order[]) {
  const t = {
    totalSales: 0, grossSales: 0, netSales: 0, taxAmount: 0, tipAmount: 0,
    discountAmount: 0, serviceChargeAmount: 0, gratuityServiceChargeAmount: 0, serviceFeeAmount: 0,
    voidAmount: 0, refundAmount: 0, guestCount: 0, checkCount: 0,
  };
  for (const order of orders) {
    if (order.voided) {
      t.voidAmount += order.checks.reduce((sum, check) => sum + (check.totalAmount || 0), 0);
      continue;
    }
    t.guestCount += order.numberOfGuests || 0;
    for (const check of order.checks) {
      const c = check as any;
      if (check.voided || c.deleted) {
        t.voidAmount += check.totalAmount || 0;
        continue;
      }
      t.checkCount += 1;
      t.taxAmount += check.taxAmount || 0;
      t.totalSales += check.totalAmount || 0;
      for (const payment of check.payments || []) {
        t.tipAmount += payment.tipAmount || 0;
        if (payment.refund) t.refundAmount += payment.refund.refundAmount || 0;
      }
      for (const sc of (check.appliedServiceCharges || []) as any[]) {
        const amt = sc?.chargeAmount || 0;
        t.serviceChargeAmount += amt;
        if (sc?.gratuity) t.gratuityServiceChargeAmount += amt;
      }
      for (const selection of check.selections || []) {
        if (selection.voided) {
          t.voidAmount += selection.price || 0;
          continue;
        }
        const net = selection.price || 0;
        t.netSales += net;
        t.grossSales += selection.preDiscountPrice ?? net;
      }
    }
  }
  t.discountAmount = t.grossSales - t.netSales;
  // Non-gratuity service charges (e.g. a 3% service fee) are the house's income; gratuity goes to staff.
  t.serviceFeeAmount = t.serviceChargeAmount - t.gratuityServiceChargeAmount;
  return t;
}

export function registerReportingTools(client: ToastClient) {
  return [
    {
      name: 'toast_get_sales_summary',
      description: 'Get comprehensive sales summary for a business date',
      inputSchema: z.object({
        businessDate: z.number().describe('Business date in YYYYMMDD format'),
        restaurantGuid: z.string().optional(),
      }),
      handler: async (args: { businessDate: number; restaurantGuid?: string }) => {
        const restGuid = args.restaurantGuid || client.getRestaurantGuid();
        
        const orders = await client.getAllPages<Order>(
          `/orders/v2/ordersBulk`,
          {
            restaurantGuid: restGuid,
            businessDate: args.businessDate,
          }
        );

        const t = summarizeSales(orders);

        return {
          businessDate: args.businessDate,
          ...t,
          averageCheck: t.checkCount > 0 ? t.netSales / t.checkCount : 0,
          averageGuestSpend: t.guestCount > 0 ? t.netSales / t.guestCount : 0,
        };
      },
    },

    {
      name: 'toast_get_hourly_sales',
      description: 'Get sales broken down by hour for a business date',
      inputSchema: z.object({
        businessDate: z.number(),
        restaurantGuid: z.string().optional(),
      }),
      handler: async (args: { businessDate: number; restaurantGuid?: string }) => {
        const restGuid = args.restaurantGuid || client.getRestaurantGuid();
        
        const orders = await client.getAllPages<Order>(
          `/orders/v2/ordersBulk`,
          {
            restaurantGuid: restGuid,
            businessDate: args.businessDate,
          }
        );

        const hourlyData: Record<number, { sales: number; orders: number; guests: number }> = {};

        orders.forEach(order => {
          if (order.voided) return;

          const hour = new Date(order.openedDate).getHours();
          if (!hourlyData[hour]) {
            hourlyData[hour] = { sales: 0, orders: 0, guests: 0 };
          }

          hourlyData[hour].orders++;
          hourlyData[hour].guests += order.numberOfGuests || 0;

          order.checks.forEach(check => {
            hourlyData[hour].sales += check.totalAmount || 0;
          });
        });

        const hourlyArray = Array.from({ length: 24 }, (_, hour) => ({
          hour,
          ...( hourlyData[hour] || { sales: 0, orders: 0, guests: 0 }),
        }));

        return {
          businessDate: args.businessDate,
          hourlyBreakdown: hourlyArray,
        };
      },
    },

    {
      name: 'toast_get_item_sales_report',
      description: 'Get sales report for menu items',
      inputSchema: z.object({
        businessDate: z.number().optional(),
        startDate: z.string().optional(),
        endDate: z.string().optional(),
        limit: z.number().optional().describe('Return top N items'),
        restaurantGuid: z.string().optional(),
      }),
      handler: async (args: { businessDate?: number; startDate?: string; endDate?: string; limit?: number; restaurantGuid?: string }) => {
        const restGuid = args.restaurantGuid || client.getRestaurantGuid();
        
        const orders = await client.getAllPages<Order>(
          `/orders/v2/ordersBulk`,
          {
            restaurantGuid: restGuid,
            businessDate: args.businessDate,
            startDate: args.startDate,
            endDate: args.endDate,
          }
        );

        const itemSales = new Map<string, MenuItemSales>();

        orders.forEach(order => {
          if (order.voided) return;

          order.checks.forEach(check => {
            check.selections.forEach(selection => {
              if (selection.voided) return;

              // Group on the menu item reference guid (selections carry the item
              // as a reference object, not a flat itemGuid), falling back to the
              // display name so unmapped items still bucket by name.
              const sel = selection as any;
              const key: string = sel.item?.guid || selection.displayName || 'unknown';
              // preDiscountPrice is the true gross; price is already net of discounts.
              const gross: number = sel.preDiscountPrice ?? selection.price ?? 0;
              const net: number = selection.price ?? gross;

              const existing = itemSales.get(key);
              if (existing) {
                existing.quantity += selection.quantity;
                existing.grossSales += gross;
                existing.netSales += net;
              } else {
                itemSales.set(key, {
                  itemGuid: sel.item?.guid || '',
                  itemName: selection.displayName || 'Unknown item',
                  quantity: selection.quantity,
                  grossSales: gross,
                  netSales: net,
                });
              }
            });
          });
        });

        let items = Array.from(itemSales.values());
        items.sort((a, b) => b.netSales - a.netSales);

        if (args.limit) {
          items = items.slice(0, args.limit);
        }

        return {
          items,
          totalItems: items.length,
          totalQuantity: items.reduce((sum, item) => sum + item.quantity, 0),
          totalSales: items.reduce((sum, item) => sum + item.netSales, 0),
        };
      },
    },

    {
      name: 'toast_get_payment_type_report',
      description: 'Get breakdown of sales by payment type',
      inputSchema: z.object({
        businessDate: z.number(),
        restaurantGuid: z.string().optional(),
      }),
      handler: async (args: { businessDate: number; restaurantGuid?: string }) => {
        const restGuid = args.restaurantGuid || client.getRestaurantGuid();
        
        const orders = await client.getAllPages<Order>(
          `/orders/v2/ordersBulk`,
          {
            restaurantGuid: restGuid,
            businessDate: args.businessDate,
          }
        );

        const paymentTypes: Record<string, { amount: number; tipAmount: number; count: number }> = {};

        orders.forEach(order => {
          order.checks.forEach(check => {
            check.payments?.forEach(payment => {
              const type = payment.type || 'UNKNOWN';
              if (!paymentTypes[type]) {
                paymentTypes[type] = { amount: 0, tipAmount: 0, count: 0 };
              }
              paymentTypes[type].amount += payment.amount;
              paymentTypes[type].tipAmount += payment.tipAmount || 0;
              paymentTypes[type].count++;
            });
          });
        });

        return {
          businessDate: args.businessDate,
          paymentTypes,
        };
      },
    },

    {
      name: 'toast_get_discount_report',
      description: 'Get report on discounts applied',
      inputSchema: z.object({
        businessDate: z.number(),
        restaurantGuid: z.string().optional(),
      }),
      handler: async (args: { businessDate: number; restaurantGuid?: string }) => {
        const restGuid = args.restaurantGuid || client.getRestaurantGuid();
        
        const orders = await client.getAllPages<Order>(
          `/orders/v2/ordersBulk`,
          {
            restaurantGuid: restGuid,
            businessDate: args.businessDate,
          }
        );

        const discounts: Record<string, { name: string; amount: number; count: number }> = {};

        const record = (discount: any) => {
          // Applied discounts reference the discount config as an object;
          // fall back to name so nothing lands under the literal "undefined".
          const key: string = discount?.discount?.guid || discount?.discountGuid || discount?.name || 'unknown';
          if (!discounts[key]) {
            discounts[key] = { name: discount?.name || 'Unknown discount', amount: 0, count: 0 };
          }
          discounts[key].amount += discount?.discountAmount || 0;
          discounts[key].count++;
        };

        orders.forEach(order => {
          order.checks.forEach(check => {
            check.appliedDiscounts?.forEach(record);
            // Item-level comps (loyalty rewards, single-item discounts) live on
            // the selection, not the check. Count both.
            check.selections?.forEach(selection => {
              if (!(selection as any).voided) {
                (selection as any).appliedDiscounts?.forEach(record);
              }
            });
          });
        });

        const discountArray = Object.entries(discounts).map(([guid, data]) => ({
          discountGuid: guid,
          ...data,
        }));

        discountArray.sort((a, b) => b.amount - a.amount);

        return {
          businessDate: args.businessDate,
          discounts: discountArray,
          totalDiscountAmount: discountArray.reduce((sum, d) => sum + d.amount, 0),
        };
      },
    },

    {
      name: 'toast_get_void_report',
      description: 'Get report on voided orders and items',
      inputSchema: z.object({
        businessDate: z.number(),
        restaurantGuid: z.string().optional(),
      }),
      handler: async (args: { businessDate: number; restaurantGuid?: string }) => {
        const restGuid = args.restaurantGuid || client.getRestaurantGuid();
        
        const orders = await client.getAllPages<Order>(
          `/orders/v2/ordersBulk`,
          {
            restaurantGuid: restGuid,
            businessDate: args.businessDate,
          }
        );

        const voidedOrders = orders.filter(o => o.voided);
        const voidedSelections: any[] = [];

        orders.forEach(order => {
          order.checks.forEach(check => {
            check.selections.forEach(selection => {
              if (selection.voided) {
                voidedSelections.push({
                  orderGuid: order.guid,
                  itemName: selection.displayName,
                  quantity: selection.quantity,
                  amount: selection.price,
                  voidDate: selection.voidDate,
                });
              }
            });
          });
        });

        const totalVoidedAmount =
          voidedOrders.reduce((sum, order) =>
            sum + order.checks.reduce((checkSum, check) => checkSum + (check.totalAmount || 0), 0),
          0) +
          voidedSelections.reduce((sum, sel) => sum + sel.amount, 0);

        return {
          businessDate: args.businessDate,
          voidedOrderCount: voidedOrders.length,
          voidedSelectionCount: voidedSelections.length,
          totalVoidedAmount,
          voidedOrders: voidedOrders.map(o => ({
            orderGuid: o.guid,
            voidDate: o.voidDate,
            amount: o.checks.reduce((sum, c) => sum + (c.totalAmount || 0), 0),
          })),
          voidedSelections,
        };
      },
    },
  ];
}
