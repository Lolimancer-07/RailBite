package com.railbite.core.util

import com.railbite.core.model.Order
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

data class BillReceiptLine(
    val description: String,
    val qty: Int,
    val ratePaise: Int,
    val amountPaise: Int,
)

/**
 * Tax-inclusive GST thermal receipt model matching Indian Railways e-catering bills
 * ("ABOVE PRICES INCLUDE TAXES", equal CGST/SGST split summing exactly to [totalPaise]).
 */
data class BillReceipt(
    val title: String,
    val subtitle: String,
    val billNo: String,
    val seatLabel: String,
    val customerLabel: String,
    val dateText: String,
    val timeText: String,
    val lines: List<BillReceiptLine>,
    val subTotalPaise: Int,
    val cgstPaise: Int,
    val sgstPaise: Int,
    val roundOffPaise: Int,
    val totalPaise: Int,
    val totalGstPaise: Int,
    val nonTaxablePaise: Int,
    val paidBy: String,
    val footerNote: String,
    val fileName: String,
)

object BillReceiptBuilder {

    private val DATE_FORMATTER = DateTimeFormatter.ofPattern("dd MMM yyyy", Locale.ENGLISH)
    private val TIME_FORMATTER = DateTimeFormatter.ofPattern("HH:mm", Locale.ENGLISH)

    /** Formats paise without currency symbol, matching thermal column figures (`0.00`, `15.00`). */
    fun formatPlain(paise: Int): String = Money.rupeesPlain(paise.coerceAtLeast(0))

    /** Formats paise with rupee prefix (`₹ 15.00`) matching thermal total rows. */
    fun formatRupee(paise: Int): String = "₹ ${formatPlain(paise)}"

    fun fromOrder(
        order: Order,
        fallbackTrainNumber: String = "",
        zoneId: ZoneId = ZoneId.systemDefault(),
    ): BillReceipt {
        val cleanTrain = Validators.normalizeTrainNumber(
            order.trainNumber.ifBlank { fallbackTrainNumber },
        )
        val subtitle = if (cleanTrain.isNotBlank()) {
            "TRAIN $cleanTrain • IRCTC E-CATERING"
        } else {
            "IRCTC E-CATERING • ONBOARD PANTRY"
        }

        val billNo = order.id.trim()
            .ifBlank { "ORDER" }
            .take(8)
            .uppercase(Locale.ENGLISH)

        val instant = runCatching { Instant.parse(order.createdAt) }
            .getOrElse { Instant.now() }
        val zoned = instant.atZone(zoneId)
        val dateText = zoned.format(DATE_FORMATTER).uppercase(Locale.ENGLISH)
        val timeText = zoned.format(TIME_FORMATTER)

        val seatPart = listOfNotNull(
            order.coach.trim().uppercase(Locale.ENGLISH).takeIf { it.isNotEmpty() },
            order.berth.takeIf { it > 0 }?.toString(),
        ).joinToString("-").ifBlank { "—" }

        val pnrPart = order.pnr.trim().takeIf { it.isNotEmpty() }?.let { "PNR $it" } ?: "PASSENGER"

        val items = order.items.orEmpty()
        val lineItems = if (items.isNotEmpty()) {
            items.map { item ->
                val qty = item.qty.coerceAtLeast(1)
                val unit = item.unitPricePaise.coerceAtLeast(0)
                BillReceiptLine(
                    description = (item.name ?: item.itemId.take(8)).trim().uppercase(Locale.ENGLISH),
                    qty = qty,
                    ratePaise = unit,
                    amountPaise = unit * qty,
                )
            }
        } else {
            listOf(
                BillReceiptLine(
                    description = "PANTRY ORDER ITEMS",
                    qty = 1,
                    ratePaise = order.totalPaise.coerceAtLeast(0),
                    amountPaise = order.totalPaise.coerceAtLeast(0),
                ),
            )
        }

        val totalPaise = if (order.totalPaise > 0) {
            order.totalPaise
        } else {
            lineItems.sumOf { it.amountPaise }
        }.coerceAtLeast(0)

        // Reverse-calculate 5% inclusive GST (CGST 2.5% + SGST 2.5%) with exact integer balance:
        // cgst == sgst always, and subTotal + cgst + sgst == totalPaise to the exact paise.
        val cgstPaise = if (totalPaise == 0) 0 else (totalPaise * 25 + 525) / 1050
        val sgstPaise = cgstPaise
        val totalGstPaise = cgstPaise + sgstPaise
        val subTotalPaise = (totalPaise - totalGstPaise).coerceAtLeast(0)

        val paidBy = if (order.paymentMode.equals("UPI_QUEUED", ignoreCase = true)) {
            "UPI"
        } else {
            "CASH"
        }

        val safeFileTag = billNo.replace(Regex("[^A-Z0-9_-]"), "").ifBlank { "ORDER" }
        return BillReceipt(
            title = "RAILBITE PANTRY",
            subtitle = subtitle,
            billNo = billNo,
            seatLabel = seatPart,
            customerLabel = pnrPart,
            dateText = dateText,
            timeText = timeText,
            lines = lineItems,
            subTotalPaise = subTotalPaise,
            cgstPaise = cgstPaise,
            sgstPaise = sgstPaise,
            roundOffPaise = 0,
            totalPaise = totalPaise,
            totalGstPaise = totalGstPaise,
            nonTaxablePaise = 0,
            paidBy = paidBy,
            footerNote = "THANKS FOR YOUR VISIT! HAPPY JOURNEY",
            fileName = "railbite-bill-$safeFileTag.pdf",
        )
    }
}
