package com.railbite.core

import com.railbite.core.model.Order
import com.railbite.core.model.OrderItem
import com.railbite.core.util.BillReceiptBuilder
import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.ZoneOffset

class BillReceiptTest {

    @Test
    fun `tax-inclusive 5 percent GST split preserves exact equality and equal CGST SGST`() {
        val amounts = listOf(0, 1000, 1500, 3000, 4500, 9000, 10500, 12345, 99999)
        for (total in amounts) {
            val order = sampleOrder(totalPaise = total)
            val receipt = BillReceiptBuilder.fromOrder(order, zoneId = ZoneOffset.UTC)

            assertEquals("CGST must equal SGST for $total", receipt.cgstPaise, receipt.sgstPaise)
            assertEquals("Total GST must equal CGST + SGST", receipt.totalGstPaise, receipt.cgstPaise + receipt.sgstPaise)
            assertEquals(
                "Subtotal + CGST + SGST must equal Total for $total",
                total,
                receipt.subTotalPaise + receipt.cgstPaise + receipt.sgstPaise,
            )
            assertEquals(total, receipt.totalPaise)
            assertEquals(0, receipt.nonTaxablePaise)
        }
    }

    @Test
    fun `formats thermal metadata columns, train number, and payment label cleanly`() {
        val order = sampleOrder(
            totalPaise = 10500,
            paymentMode = "UPI_QUEUED",
            trainNumber = " 88412 ",
            items = listOf(
                OrderItem(itemId = "i1", qty = 1, unitPricePaise = 1500, name = "Masala Chai"),
                OrderItem(itemId = "i2", qty = 1, unitPricePaise = 9000, name = "Packed Veg Biryani"),
            ),
        )
        val receipt = BillReceiptBuilder.fromOrder(order, zoneId = ZoneOffset.UTC)

        assertEquals("RAILBITE PANTRY", receipt.title)
        assertEquals("TRAIN 88412 • IRCTC E-CATERING", receipt.subtitle)
        assertEquals("EB2BFE67", receipt.billNo)
        assertEquals("B2-14", receipt.seatLabel)
        assertEquals("PNR 8492000001", receipt.customerLabel)
        assertEquals("27 NOV 2026", receipt.dateText)
        assertEquals("15:18", receipt.timeText)
        assertEquals("UPI", receipt.paidBy)
        assertEquals("railbite-bill-EB2BFE67.pdf", receipt.fileName)
        assertEquals(2, receipt.lines.size)
        assertEquals("MASALA CHAI", receipt.lines[0].description)
        assertEquals("15.00", BillReceiptBuilder.formatPlain(receipt.lines[0].ratePaise))
        assertEquals("₹ 105.00", BillReceiptBuilder.formatRupee(receipt.totalPaise))
    }

    @Test
    fun `empty item list falls back to single summary line and CASH label`() {
        val order = sampleOrder(totalPaise = 5000, paymentMode = "COD", trainNumber = "", items = emptyList())
        val receipt = BillReceiptBuilder.fromOrder(order, fallbackTrainNumber = "15669", zoneId = ZoneOffset.UTC)

        assertEquals("TRAIN 15669 • IRCTC E-CATERING", receipt.subtitle)
        assertEquals("CASH", receipt.paidBy)
        assertEquals(1, receipt.lines.size)
        assertEquals("PANTRY ORDER ITEMS", receipt.lines[0].description)
        assertEquals(5000, receipt.lines[0].amountPaise)
    }

    private fun sampleOrder(
        totalPaise: Int,
        paymentMode: String = "COD",
        trainNumber: String = "12345",
        items: List<OrderItem>? = listOf(
            OrderItem(itemId = "10000000-0000-0000-0000-000000000001", qty = 1, unitPricePaise = totalPaise, name = "Masala Chai"),
        ),
    ) = Order(
        id = "eb2bfe67-1190-4f5c-8dfb-641934a86e41",
        trainNumber = trainNumber,
        pnr = "8492000001",
        coach = "B2",
        berth = 14,
        diners = 1,
        track = "READY",
        status = "DELIVERED",
        paymentMode = paymentMode,
        totalPaise = totalPaise,
        source = "WIFI",
        verified = 1,
        createdAt = "2026-11-27T15:18:00Z",
        updatedAt = "2026-11-27T15:25:00Z",
        items = items,
    )
}
