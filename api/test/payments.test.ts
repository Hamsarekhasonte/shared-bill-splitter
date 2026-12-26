import { describe, expect, it } from 'vitest'
import { type Balance, call, createBill, createHome, type Share } from './helpers'

async function setup() {
  const { homeId, members } = await createHome(['Asha', 'Ben'])
  const bill = await createBill(homeId, 1000)
  const firstShare = bill.body.shares[0]
  if (!firstShare) throw new Error('bill has no shares')
  return { homeId, members, billId: bill.body.id, firstShare }
}

function pay(billId: string, shareId: string, key?: string, amountCents?: number) {
  return call<Share>('POST', `/api/bills/${billId}/shares/${shareId}/pay`, {
    body: amountCents === undefined ? undefined : { amountCents },
    headers: key ? { 'Idempotency-Key': key } : {},
  })
}

function balances(homeId: string) {
  return call<{ balances: Balance[] }>('GET', `/api/homes/${homeId}/balances`)
}

describe('pay a share', () => {
  it('marks the share as paid', async () => {
    const { billId, firstShare } = await setup()

    const paid = await pay(billId, firstShare.id, crypto.randomUUID())

    expect(paid.status).toBe(200)
    expect(paid.body.id).toBe(firstShare.id)
    expect(paid.body.paidAt).toEqual(expect.any(String))
  })

  it('rejects a request with no Idempotency-Key header', async () => {
    const { billId, firstShare } = await setup()

    const paid = await pay(billId, firstShare.id)

    expect(paid.status).toBe(400)
  })

  it('returns the same answer when the same key is sent twice, and pays once', async () => {
    const { homeId, billId, firstShare } = await setup()
    const key = crypto.randomUUID()

    const first = await pay(billId, firstShare.id, key)
    const second = await pay(billId, firstShare.id, key)

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(second.body.paidAt).toBe(first.body.paidAt)
    const outstanding = await balances(homeId)
    expect(outstanding.body.balances.map((balance) => balance.outstandingCents)).toEqual([0, 500])
  })

  it('rejects a second payment of an already paid share with a different key', async () => {
    const { billId, firstShare } = await setup()
    await pay(billId, firstShare.id, crypto.randomUUID())

    const again = await pay(billId, firstShare.id, crypto.randomUUID())

    expect(again.status).toBe(409)
  })

  it('returns 404 when the share does not exist', async () => {
    const { billId } = await setup()

    const paid = await pay(billId, 'does-not-exist', crypto.randomUUID())

    expect(paid.status).toBe(404)
  })

  it('returns 404 when the bill does not exist', async () => {
    const { firstShare } = await setup()

    const paid = await pay('does-not-exist', firstShare.id, crypto.randomUUID())

    expect(paid.status).toBe(404)
  })

  it('accepts partial payments and subtracts them from the outstanding balance', async () => {
    const { homeId, billId, firstShare } = await setup()

    const paid = await pay(billId, firstShare.id, 'partial-250', 250)
    const outstanding = await balances(homeId)

    expect(paid.status).toBe(200)
    expect(paid.body.amountCents).toBe(250)
    expect(paid.body.paidAt).toEqual(expect.any(String))
    expect(outstanding.body.balances.map((balance) => balance.outstandingCents)).toEqual([250, 500])
  })

  it('rejects an overpayment without changing the outstanding balance', async () => {
    const { homeId, billId, firstShare } = await setup()
    await pay(billId, firstShare.id, 'partial-300', 300)

    const overpayment = await pay(billId, firstShare.id, 'too-much', 201)
    const outstanding = await balances(homeId)

    expect(overpayment.status).toBe(422)
    expect(outstanding.body.balances.map((balance) => balance.outstandingCents)).toEqual([200, 500])
  })

  it('replays a partial payment with the same key without charging twice', async () => {
    const { homeId, billId, firstShare } = await setup()
    const first = await pay(billId, firstShare.id, 'retry-partial', 175)
    const retry = await pay(billId, firstShare.id, 'retry-partial', 175)
    const outstanding = await balances(homeId)

    expect(retry.status).toBe(200)
    expect(retry.body).toEqual(first.body)
    expect(outstanding.body.balances.map((balance) => balance.outstandingCents)).toEqual([325, 500])
  })

  it('rejects reuse of a payment key with a different amount', async () => {
    const { billId, firstShare } = await setup()
    await pay(billId, firstShare.id, 'changed-amount-key', 100)

    const conflict = await pay(billId, firstShare.id, 'changed-amount-key', 125)

    expect(conflict.status).toBe(409)
  })

  it('allows only one of two concurrent payments that together exceed the balance', async () => {
    const { homeId, billId, firstShare } = await setup()
    const responses = await Promise.all([
      pay(billId, firstShare.id, 'race-350-a', 350),
      pay(billId, firstShare.id, 'race-350-b', 350),
    ])
    const outstanding = await balances(homeId)

    expect(responses.map((response) => response.status).sort()).toEqual([200, 422])
    expect(outstanding.body.balances.map((balance) => balance.outstandingCents)).toEqual([150, 500])
  })
})

describe('balances', () => {
  it('lists what each member still owes, in the order members were added', async () => {
    const { homeId, members } = await setup()

    const outstanding = await balances(homeId)

    expect(outstanding.status).toBe(200)
    expect(outstanding.body.balances).toEqual([
      { memberId: members[0]?.id, name: 'Asha', outstandingCents: 500 },
      { memberId: members[1]?.id, name: 'Ben', outstandingCents: 500 },
    ])
  })

  it('adds up the unpaid shares of several bills', async () => {
    const { homeId, billId, firstShare } = await setup()
    await createBill(homeId, 300)
    await pay(billId, firstShare.id, crypto.randomUUID())

    const outstanding = await balances(homeId)

    expect(outstanding.body.balances.map((balance) => balance.outstandingCents)).toEqual([150, 650])
  })

  it('returns 404 when the home does not exist', async () => {
    const outstanding = await balances('does-not-exist')

    expect(outstanding.status).toBe(404)
  })
})
